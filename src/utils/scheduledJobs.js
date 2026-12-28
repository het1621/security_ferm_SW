const logger = require('./logger.js');
const cron = require('node-cron');
const { query, withTransaction } = require('../database/connection');
const { sendEmail } = require('./email');
const { runForEachActiveTenant } = require('../tenancy/tenantJobRunner');
const { calculateInvoiceAmounts, resolveTaxConfig } = require('../services/invoicing/invoiceCalculator');
const {
  generateInvoiceNumberAtomic,
  recordFinancialAudit,
  addDaysIso,
} = require('../services/invoicing/invoiceService');

function getNextMonthBillingPeriod(referenceDate = new Date()) {
  const year = referenceDate.getUTCFullYear();
  const month0 = referenceDate.getUTCMonth(); // 0..11
  const invoiceDate = referenceDate.toISOString().slice(0, 10);
  const startDt = new Date(Date.UTC(year, month0 + 1, 1));
  const endDt = new Date(Date.UTC(year, month0 + 2, 0));
  return {
    invoiceDate,
    dueDate: addDaysIso(invoiceDate, 15),
    billingStart: startDt.toISOString().slice(0, 10),
    billingEnd: endDt.toISOString().slice(0, 10),
  };
}

/**
 * Generates draft invoices for active clients for the upcoming calendar month
 * using the canonical invoiceCalculator, atomic FY numbering, exact-period
 * idempotency inside a single transaction, and financial audit logging.
 */
async function runMonthlyAutoInvoices(referenceDate = new Date()) {
  const clientsResult = await query('SELECT id FROM clients WHERE is_active = 1 ORDER BY id ASC');
  const activeClients = clientsResult.rows;

  if (activeClients.length === 0) {
    logger.info('[CRON] No active clients found.');
    return { created: 0, skipped: 0, errors: 0 };
  }

  const { invoiceDate, dueDate, billingStart, billingEnd } = getNextMonthBillingPeriod(referenceDate);
  const orgStateCode = process.env.ORG_STATE_CODE || null;

  let createdCount = 0;
  let skippedCount = 0;
  let errorCount = 0;

  for (const { id: clientId } of activeClients) {
    try {
      const outcome = await withTransaction(async (tx) => {
        const clientRes = await tx.query(
          'SELECT id, monthly_rate, state, is_active FROM clients WHERE id = ? FOR UPDATE',
          [clientId]
        );
        if (clientRes.rows.length === 0 || !clientRes.rows[0].is_active) {
          return 'skipped';
        }
        const client = clientRes.rows[0];
        const monthlyRate = parseFloat(client.monthly_rate);
        if (!Number.isFinite(monthlyRate) || monthlyRate <= 0) {
          return 'skipped';
        }

        // Exact target period check prevents one month's invoice from skipping next month.
        const checkExists = await tx.query(
          `SELECT id FROM invoices
           WHERE client_id = ?
             AND billing_period_start = ?
             AND billing_period_end = ?
             AND status <> 'cancelled'
           LIMIT 1`,
          [client.id, billingStart, billingEnd]
        );
        if (checkExists.rows.length > 0) {
          return 'skipped';
        }

        const taxCfg = resolveTaxConfig({
          tax_rate: 18,
          client_state_code: client.state || null,
          org_state_code: orgStateCode,
        });
        const amounts = calculateInvoiceAmounts(
          monthlyRate,
          billingStart,
          billingEnd,
          taxCfg.tax_type,
          0,
          false,
          {
            tax_rate: taxCfg.tax_rate,
            client_state_code: client.state || null,
            org_state_code: orgStateCode,
          }
        );

        const invoiceNumber = await generateInvoiceNumberAtomic(tx, invoiceDate);

        const ins = await tx.query(
          `INSERT INTO invoices
           (client_id, invoice_number, invoice_date, due_date, billing_period_start, billing_period_end,
            amount_subtotal, tax_rate, tax_amount, total_amount, discount_amount, final_amount,
            payment_received, payment_due, tax_type, cgst_amount, sgst_amount, igst_amount,
            is_rcm_applicable, status, created_by)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?, ?, 'draft', NULL)`,
          [
            client.id,
            invoiceNumber,
            invoiceDate,
            dueDate,
            billingStart,
            billingEnd,
            amounts.amount_subtotal,
            amounts.tax_rate,
            amounts.tax_amount,
            amounts.total_amount,
            amounts.discount_amount,
            amounts.final_amount,
            amounts.final_amount,
            amounts.tax_type,
            amounts.cgst_amount,
            amounts.sgst_amount,
            amounts.igst_amount,
            amounts.is_rcm_applicable,
          ]
        );

        await recordFinancialAudit(tx, {
          entityType: 'invoice',
          entityId: ins.insertId,
          eventType: 'monthly_auto_invoice_created',
          amount: amounts.final_amount,
          payload: {
            invoice_number: invoiceNumber,
            billing_period_start: billingStart,
            billing_period_end: billingEnd,
            tax_type: amounts.tax_type,
            tax_rate: amounts.tax_rate,
          },
          actorId: null,
        });

        return 'created';
      });

      if (outcome === 'created') createdCount++;
      else skippedCount++;
    } catch (err) {
      logger.error(`[CRON] Error creating invoice for client ${clientId}:`, err);
      errorCount++;
    }
  }

  logger.info(`[CRON] Invoice generation completed: ${createdCount} created, ${skippedCount} skipped, ${errorCount} errors.`);
  return { created: createdCount, skipped: skippedCount, errors: errorCount, billingStart, billingEnd };
}

async function alertAdmin(subject, text) {
  try {
    const adminResult = await query("SELECT email FROM users WHERE role = 'admin' LIMIT 1");
    if (adminResult.rows.length > 0 && adminResult.rows[0].email) {
      await sendEmail({ to: adminResult.rows[0].email, subject, text });
    }
  } catch (mailErr) {
    logger.error('Failed to send CRON failure alert:', mailErr.message);
  }
}

const startScheduledJobs = () => {
  // Auto-generate invoices on the 1st of every month at 00:01 AM
  cron.schedule('1 0 1 * *', () =>
    runForEachActiveTenant('monthly_auto_invoice', async () => {
      logger.info('[CRON] Running monthly auto-invoice generation...');
      try {
        await runMonthlyAutoInvoices(new Date());
      } catch (error) {
        logger.error('[CRON] Failed to run monthly invoice generation:', error);
        await alertAdmin(
          'URGENT: Monthly Auto-Invoice CRON Failed',
          `The automated monthly invoice generation job failed.\n\nError details:\n${error.message}`
        );
      }
    })
  );

  // Auto-mark overdue invoices every day at 06:00 AM
  cron.schedule('0 6 * * *', () =>
    runForEachActiveTenant('mark_overdue_invoices', async () => {
      try {
        const result = await query(
          `UPDATE invoices SET status = 'overdue', updated_at = CURRENT_TIMESTAMP
           WHERE status IN ('pending', 'partially_paid')
             AND due_date < CURDATE()
             AND payment_due > 0`
        );
        if (result.rowCount > 0) {
          logger.info(`[CRON] Marked ${result.rowCount} invoice(s) as overdue.`);
        }
      } catch (error) {
        logger.error('[CRON] Failed to update overdue invoices:', error);
        await alertAdmin(
          'CRON Warning: Overdue Invoices Failed',
          `The daily overdue invoices cron job failed.\n\nError details:\n${error.message}`
        );
      }
    })
  );

  // Process recurring expenses every day at 01:00 AM
  cron.schedule('0 1 * * *', () =>
    runForEachActiveTenant('recurring_expenses', async () => {
      try {
        const today = new Date().toISOString().split('T')[0];
        const result = await query(
          'SELECT * FROM recurring_expenses WHERE is_active = 1 AND next_run_date <= ?',
          [today]
        );

        let processed = 0;
        for (const reqExp of result.rows) {
          try {
            await withTransaction(async (tx) => {
              await tx.query(
                `INSERT INTO expenses (expense_date, category, description, amount, payment_method, vendor_id, status, created_by)
                 VALUES (?, ?, ?, ?, ?, ?, 'pending', ?)`,
                [today, reqExp.category, reqExp.title, reqExp.amount, reqExp.payment_method, reqExp.vendor_id, reqExp.created_by]
              );

              const nextDate = new Date(reqExp.next_run_date);
              if (reqExp.frequency === 'weekly') {
                nextDate.setDate(nextDate.getDate() + 7);
              } else if (reqExp.frequency === 'monthly') {
                nextDate.setMonth(nextDate.getMonth() + 1);
              } else if (reqExp.frequency === 'yearly') {
                nextDate.setFullYear(nextDate.getFullYear() + 1);
              }

              await tx.query(
                'UPDATE recurring_expenses SET next_run_date = ? WHERE id = ?',
                [nextDate.toISOString().split('T')[0], reqExp.id]
              );
            });
            processed++;
          } catch (txnErr) {
            logger.error(`Failed to process recurring expense ID ${reqExp.id}:`, txnErr);
            throw txnErr;
          }
        }
        if (processed > 0) {
          logger.info(`[CRON] Processed ${processed} recurring expenses.`);
        }
      } catch (error) {
        logger.error('[CRON] Failed to process recurring expenses:', error);
        await alertAdmin(
          'CRON Warning: Recurring Expenses Failed',
          `The daily recurring expenses cron job failed.\n\nError details:\n${error.message}`
        );
      }
    })
  );

  // Process recurring invoices every day at 9:00 AM
  cron.schedule('0 9 * * *', () =>
    runForEachActiveTenant('recurring_invoices', async () => {
      logger.info('[CRON] Running recurring invoice generation...');
      try {
        const recurringService = require('../services/invoicing/recurringInvoices');
        const dueInvoices = await recurringService.getDueForGeneration();

        if (dueInvoices.length === 0) {
          logger.info('[CRON] No recurring invoices due for generation.');
          return;
        }

        let generated = 0;
        let errors = 0;

        for (const recurring of dueInvoices) {
          try {
            const result = await recurringService.generateInvoice(recurring.id, {
              expectedBillingStart: recurring.next_invoice_date,
            });
            generated++;
            logger.info(`[CRON] Generated invoice ${result.invoice_number} from recurring #${recurring.id}`);

            if (recurring.client_email) {
              try {
                await sendEmail({
                  to: recurring.client_email,
                  subject: `Invoice ${result.invoice_number} - ${recurring.client_name}`,
                  text: `Dear ${recurring.client_name},\n\nA new invoice (${result.invoice_number}) has been generated for Rs. ${result.amount}.\nBilling period: ${result.billing_period.start} to ${result.billing_period.end}.\n\nPlease process the payment at your earliest convenience.\n\nRegards,\nSecurity Firm Management`,
                });
              } catch (emailErr) {
                logger.warn(`Email notification failed for recurring #${recurring.id}: ${emailErr.message}`);
              }
            }
          } catch (genErr) {
            errors++;
            logger.error(`[CRON] Failed to generate from recurring #${recurring.id}:`, genErr);
          }
        }

        logger.info(`[CRON] Recurring invoice generation completed: ${generated} generated, ${errors} errors.`);
      } catch (error) {
        logger.error('[CRON] Failed to run recurring invoice generation:', error);
        await alertAdmin(
          'CRON: Recurring Invoice Generation Failed',
          `The recurring invoice generation cron job failed.\n\nError: ${error.message}`
        );
      }
    })
  );

  // Send recurring invoice reminders every day at 8:00 AM
  cron.schedule('0 8 * * *', () =>
    runForEachActiveTenant('recurring_invoice_reminders', async () => {
      try {
        const recurringService = require('../services/invoicing/recurringInvoices');
        const dueForReminder = await recurringService.getDueForReminder();

        for (const recurring of dueForReminder) {
          if (recurring.client_email) {
            try {
              await sendEmail({
                to: recurring.client_email,
                subject: `Upcoming Invoice Reminder - ${recurring.client_name}`,
                text: `Dear ${recurring.client_name},\n\nThis is a reminder that your next invoice will be generated on ${recurring.next_invoice_date}.\nMonthly rate: Rs. ${recurring.monthly_rate}\n\nRegards,\nSecurity Firm Management`,
              });
            } catch (emailErr) {
              logger.warn(`Reminder email failed for recurring #${recurring.id}: ${emailErr.message}`);
            }
          }
        }

        if (dueForReminder.length > 0) {
          logger.info(`[CRON] Sent ${dueForReminder.length} renewal reminders.`);
        }
      } catch (error) {
        logger.error('[CRON] Failed to send recurring invoice reminders:', error);
      }
    })
  );

  // Enforce DPDP retention policies for non-statutory operational tables daily at 03:30 AM
  cron.schedule('30 3 * * *', () =>
    runForEachActiveTenant('dpdp_retention', async () => {
      try {
        const { enforceRetentionPolicies } = require('../services/dpdp/dpdpService');
        const summary = await enforceRetentionPolicies();
        logger.info('[CRON] DPDP retention enforcement completed:', summary);
      } catch (error) {
        logger.error('[CRON] Failed to enforce DPDP retention policies:', error.message);
      }
    })
  );

  logger.info('Scheduled jobs initialized');
};

module.exports = { startScheduledJobs, runMonthlyAutoInvoices, getNextMonthBillingPeriod };
