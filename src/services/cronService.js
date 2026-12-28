const cron = require('node-cron');
const { withTransaction } = require('../database/connection');
const logger = require('../utils/logger');
const { runForEachActiveTenant } = require('../tenancy/tenantJobRunner');

const getNextRunDate = (dateStr, frequency) => {
  const date = new Date(dateStr);
  switch (frequency) {
    case 'daily':
      date.setDate(date.getDate() + 1);
      break;
    case 'weekly':
      date.setDate(date.getDate() + 7);
      break;
    case 'monthly':
      date.setMonth(date.getMonth() + 1);
      break;
    case 'quarterly':
      date.setMonth(date.getMonth() + 3);
      break;
    case 'yearly':
      date.setFullYear(date.getFullYear() + 1);
      break;
    default:
      date.setMonth(date.getMonth() + 1);
  }
  return date.toISOString().split('T')[0];
};

const processRecurringVouchers = async () => {
  logger.info('Running recurring vouchers job...');

  try {
    const processedCount = await withTransaction(async (tx) => {
      const recurringRes = await tx.query(`
        SELECT rv.*, v.*, rv.id AS recurring_id
        FROM recurring_vouchers rv
        JOIN vouchers v ON rv.template_voucher_id = v.id
        WHERE rv.is_active = 1 AND rv.next_run_date <= CURDATE()
      `);
      const recurring = recurringRes.rows;

      if (recurring.length === 0) {
        return 0;
      }

      logger.info(`Found ${recurring.length} recurring vouchers to process.`);

      const prefixMap = {
        cash_payment: 'CP',
        cash_receipt: 'CR',
        bank_payment: 'BP',
        bank_receipt: 'BR',
        journal: 'JV',
        contra: 'CT',
        debit_note: 'DN',
        credit_note: 'CN',
      };

      for (const rv of recurring) {
        const prefix = prefixMap[rv.voucher_type] || 'JV';
        const year = new Date().getFullYear().toString();

        const lastCounterRes = await tx.query(
          `SELECT id, last_number FROM voucher_counters
           WHERE voucher_type = ? AND financial_year = ?
           FOR UPDATE`,
          [rv.voucher_type, year]
        );
        const lastCounter = lastCounterRes.rows[0];

        let nextNum = 1;
        if (lastCounter) {
          nextNum = Number(lastCounter.last_number) + 1;
          await tx.query('UPDATE voucher_counters SET last_number = ? WHERE id = ?', [nextNum, lastCounter.id]);
        } else {
          await tx.query(
            `INSERT INTO voucher_counters (voucher_type, financial_year, last_number)
             VALUES (?, ?, ?)`,
            [rv.voucher_type, year, 1]
          );
        }

        const voucherNumber = `${prefix}/${year}/${String(nextNum).padStart(4, '0')}`;

        await tx.query(
          `INSERT INTO vouchers (
            voucher_number, voucher_type, voucher_date, amount, debit_account_id, credit_account_id,
            party_type, party_id, party_name, reference_type, reference_id, narration,
            status, due_date, category, created_by
          ) VALUES (
            ?, ?, CURDATE(), ?, ?, ?,
            ?, ?, ?, ?, ?, ?,
            'pending_approval', ?, ?, ?
          )`,
          [
            voucherNumber, rv.voucher_type, rv.amount, rv.debit_account_id, rv.credit_account_id,
            rv.party_type, rv.party_id, rv.party_name, rv.reference_type, rv.reference_id,
            `(Auto-generated via Recurring #${rv.recurring_id}) ${rv.narration || ''}`,
            rv.due_date, rv.category, rv.created_by,
          ]
        );

        const nextRunDate = getNextRunDate(rv.next_run_date, rv.frequency);
        await tx.query('UPDATE recurring_vouchers SET next_run_date = ? WHERE id = ?', [nextRunDate, rv.recurring_id]);
      }

      return recurring.length;
    });

    if (processedCount > 0) {
      logger.info(`Successfully processed ${processedCount} recurring vouchers.`);
    }
  } catch (err) {
    logger.error('Error processing recurring vouchers:', err);
  }
};

const initCronJobs = () => {
  cron.schedule('0 0 * * *', async () => {
    await runForEachActiveTenant('recurring_vouchers', () => processRecurringVouchers());
  });
  logger.info('Cron jobs initialized (Recurring Vouchers)');
};

module.exports = { initCronJobs, processRecurringVouchers };
