const logger = require('../utils/logger.js');
const express = require('express');
const router = express.Router();
const Decimal = require('decimal.js');
const { query, withTransaction } = require('../database/connection');
const { authMiddleware, requirePermission } = require('../middleware/auth');
const { validate, schemas } = require('../middleware/validators');
const { sendEmail } = require('../utils/email');
const { generateInvoicePDF } = require('../utils/pdfGenerator');
const { saveStatement } = require('../utils/statementSaver');
const { logError } = require('../utils/errorLogger');
const {
  calculateInvoiceAmounts,
  calculateTaxAndTotals,
  resolveTaxConfig,
} = require('../services/invoicing/invoiceCalculator');
const {
  generateInvoiceNumberAtomic,
  recordFinancialAudit,
  addDaysIso,
} = require('../services/invoicing/invoiceService');

router.use(authMiddleware);
router.use(requirePermission('manage_invoices'));

// GET /api/invoices
router.get('/', async (req, res) => {
  try {
    const { client_id, status, from_date, to_date, page = 1, limit = 50 } = req.query;
    let conditions = [];
    let params = [];
    let pc = 1;

    if (client_id) { conditions.push('i.client_id = ?'); params.push(client_id); }
    if (status) { conditions.push('i.status = ?'); params.push(status); }
    if (from_date) { conditions.push('i.invoice_date >= ?'); params.push(from_date); }
    if (to_date) { conditions.push('i.invoice_date <= ?'); params.push(to_date); }

    const where = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
    const offset = (parseInt(page, 10) - 1) * parseInt(limit, 10);

    const result = await query(
      `SELECT i.*, c.name as client_name, c.email as client_email, c.phone as client_phone,
        c.address as client_address, c.city as client_city, c.contact_person
       FROM invoices i
       JOIN clients c ON i.client_id = c.id
       ${where}
       ORDER BY i.invoice_date DESC, i.created_at DESC
       LIMIT ? OFFSET ?`,
      [...params, parseInt(limit, 10), offset]
    );

    const countResult = await query(`SELECT COUNT(*) AS count FROM invoices i ${where}`, params);

    res.json({
      success: true,
      data: result.rows,
      pagination: { total: parseInt(countResult.rows[0].count), page: parseInt(page), limit: parseInt(limit) }
    });
  } catch (error) {
    logError(error, typeof req !== 'undefined' ? req : {}, { feature: 'invoices' });
    logger.error('Get invoices error:', error);
    res.status(500).json({ success: false, message: 'Failed to fetch invoices' });
  }
});

// GET /api/invoices/:id
router.get('/:id', async (req, res) => {
  try {
    const result = await query(
      `SELECT i.*, c.name as client_name, c.email as client_email, c.phone as client_phone,
        c.address as client_address, c.city as client_city, c.state as client_state,
        c.contact_person, c.gst_number as client_gst
       FROM invoices i
       JOIN clients c ON i.client_id = c.id
       WHERE i.id = ?`,
      [req.params.id]
    );
    if (result.rowCount === 0) {
      return res.status(404).json({ success: false, message: 'Invoice not found' });
    }

    // Also fetch payments
    const payments = await query(
      'SELECT * FROM payments WHERE invoice_id = ? ORDER BY payment_date DESC',
      [req.params.id]
    );

    res.json({ success: true, data: { ...result.rows[0], payments: payments.rows } });
  } catch (error) {
    logError(error, typeof req !== 'undefined' ? req : {}, { feature: 'invoices' });
    res.status(500).json({ success: false, message: 'Failed to fetch invoice' });
  }
});

// POST /api/invoices
router.post('/', validate(schemas.createInvoice), async (req, res) => {
  try {
    const {
      client_id,
      billing_period_start,
      billing_period_end,
      invoice_date,
      is_rcm_applicable = false,
      discount_amount = 0,
      notes = null,
      tax_type: raw_tax_type,
      tax_rate: raw_tax_rate,
    } = req.body;

    if (!client_id || !billing_period_start || !billing_period_end) {
      return res.status(400).json({ success: false, message: 'Client ID, billing period start and end are required' });
    }

    const inv_date = invoice_date || new Date().toISOString().split('T')[0];
    const dueDays = parseInt(process.env.INVOICE_DUE_DAYS, 10) || 30;
    const due_date = addDaysIso(inv_date, dueDays);

    const { createdInvoice, client, amounts } = await withTransaction(async (tx) => {
      // Acquire the FY sequence lock first to avoid cross-row lock-order deadlocks
      // when multiple invoices are created concurrently for the same client.
      const invoice_number = await generateInvoiceNumberAtomic(tx, inv_date);

      const existingInvoice = await tx.query(
        'SELECT id FROM invoices WHERE client_id = ? AND billing_period_start = ? AND billing_period_end = ?',
        [client_id, billing_period_start, billing_period_end]
      );
      if (existingInvoice.rows.length > 0) {
        const dupErr = new Error('An invoice already exists for this client for the specified billing period.');
        dupErr.statusCode = 409;
        throw dupErr;
      }

      const clientResult = await tx.query('SELECT * FROM clients WHERE id = ? AND is_active = 1', [client_id]);
      if (clientResult.rows.length === 0) {
        const notFound = new Error('Client not found or inactive');
        notFound.statusCode = 404;
        throw notFound;
      }
      const clientRow = clientResult.rows[0];

      const taxCfg = resolveTaxConfig({ tax_type: raw_tax_type, tax_rate: raw_tax_rate });
      const calcAmounts = calculateInvoiceAmounts(
        clientRow.monthly_rate,
        billing_period_start,
        billing_period_end,
        taxCfg.tax_type,
        discount_amount || 0,
        Boolean(is_rcm_applicable),
        { tax_rate: taxCfg.tax_rate }
      );

      const result = await tx.query(
        `INSERT INTO invoices (
          invoice_number, client_id, invoice_date, due_date, billing_period_start, billing_period_end,
          amount_subtotal, tax_rate, tax_amount, tax_type, cgst_amount, sgst_amount, igst_amount,
          is_rcm_applicable, total_amount, discount_amount, final_amount, payment_due, notes, created_by
        ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
        [
          invoice_number,
          client_id,
          inv_date,
          due_date,
          billing_period_start,
          billing_period_end,
          calcAmounts.amount_subtotal,
          calcAmounts.tax_rate,
          calcAmounts.tax_amount,
          calcAmounts.tax_type,
          calcAmounts.cgst_amount,
          calcAmounts.sgst_amount,
          calcAmounts.igst_amount,
          calcAmounts.is_rcm_applicable,
          calcAmounts.total_amount,
          calcAmounts.discount_amount,
          calcAmounts.final_amount,
          calcAmounts.final_amount,
          notes || null,
          req.user.userId,
        ]
      );

      const createdRes = await tx.query('SELECT * FROM invoices WHERE id = ?', [result.insertId]);
      const created = createdRes.rows[0];

      await recordFinancialAudit(tx, {
        entityType: 'invoice',
        entityId: created.id,
        eventType: 'invoice_created',
        amount: calcAmounts.final_amount,
        payload: {
          invoice_number,
          client_id,
          billing_period_start,
          billing_period_end,
          tax_type: calcAmounts.tax_type,
          tax_rate: calcAmounts.tax_rate,
          tax_amount: calcAmounts.tax_amount,
          final_amount: calcAmounts.final_amount,
        },
        actorId: req.user.userId,
      });

      return { createdInvoice: created, client: clientRow, amounts: calcAmounts };
    });

    // Auto-save Invoice statement
    saveStatement({
      domain: 'invoice',
      statement_number: createdInvoice.invoice_number,
      title: `Invoice for ${client.name} - ${billing_period_start} to ${billing_period_end}`,
      reference_id: createdInvoice.id,
      reference_type: 'invoice',
      statement_data: {
        ...createdInvoice,
        client_name: client.name,
        client_address: client.address,
        client_city: client.city,
        client_state: client.state,
        client_gst: client.gst_number,
        client_phone: client.phone,
        client_email: client.email,
      },
      total_amount: amounts.final_amount,
      tax_amount: amounts.tax_amount,
      period_from: billing_period_start,
      period_to: billing_period_end,
      party_name: client.name,
      party_id: client.id,
      generated_by: req.user.userId,
    });

    // Auto-save GST entry if tax is applied
    if (amounts.tax_type === 'cgst_sgst' || amounts.tax_type === 'igst') {
      saveStatement({
        domain: 'gst',
        statement_number: `GST-${createdInvoice.invoice_number}`,
        title: `GST Entry: ${client.name} - ${createdInvoice.invoice_number}`,
        reference_id: createdInvoice.id,
        reference_type: 'invoice',
        statement_data: {
          invoice_number: createdInvoice.invoice_number,
          client_name: client.name,
          client_gst: client.gst_number,
          taxable_value: amounts.taxable_amount,
          tax_type: amounts.tax_type,
          tax_rate: amounts.tax_rate,
          cgst: amounts.cgst_amount,
          sgst: amounts.sgst_amount,
          igst: amounts.igst_amount,
          total: amounts.final_amount,
          is_rcm: Boolean(amounts.is_rcm_applicable),
        },
        total_amount: amounts.final_amount,
        tax_amount: amounts.tax_amount,
        period_from: billing_period_start,
        period_to: billing_period_end,
        party_name: client.name,
        party_id: client.id,
        generated_by: req.user.userId,
      });
    }

    res.status(201).json({ success: true, data: createdInvoice, message: 'Invoice created successfully' });
  } catch (error) {
    if (error.statusCode) {
      return res.status(error.statusCode).json({ success: false, message: error.message });
    }
    if (error.code === 'ER_DUP_ENTRY') {
      return res.status(409).json({ success: false, message: 'Duplicate invoice number or billing period conflict' });
    }
    logError(error, typeof req !== 'undefined' ? req : {}, { feature: 'invoices' });
    logger.error('Create invoice error:', error);
    res.status(500).json({ success: false, message: 'Failed to create invoice' });
  }
});


// POST /api/invoices/:id/payment
router.post('/:id/payment', validate(schemas.recordPayment), async (req, res) => {
  try {
    // Support 'amount' as alias for 'amount_paid', 'reference_number' as alias for 'transaction_reference'
    const rawAmountPaid = req.body.amount_paid !== undefined ? req.body.amount_paid : req.body.amount;
    const transaction_reference = req.body.transaction_reference || req.body.reference_number || null;
    const { tds_deducted = 0, payment_date, payment_method, notes = null } = req.body;
    const rawIdempotencyKey = req.get('Idempotency-Key') || req.body.idempotency_key || null;
    const idempotencyKey = typeof rawIdempotencyKey === 'string' && rawIdempotencyKey.trim()
      ? rawIdempotencyKey.trim()
      : null;

    if (idempotencyKey && idempotencyKey.length > 128) {
      return res.status(400).json({ success: false, message: 'Idempotency-Key must be 128 characters or fewer' });
    }
    if (rawAmountPaid === undefined || rawAmountPaid === null || !payment_method) {
      return res.status(400).json({ success: false, message: 'Amount and payment method are required' });
    }

    const amountPaidDec = new Decimal(rawAmountPaid || 0).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
    const tdsDec = new Decimal(tds_deducted || 0).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
    if (amountPaidDec.lessThanOrEqualTo(0) || tdsDec.lessThan(0)) {
      return res.status(400).json({ success: false, message: 'Payment amount must be positive and TDS cannot be negative' });
    }

    const payDate = payment_date || new Date().toISOString().split('T')[0];

    let txOutcome;
    try {
      txOutcome = await withTransaction(async (tx) => {
        // Lock the invoice row FIRST so concurrent payment requests (including
        // duplicate Idempotency-Key calls) serialize without PK gap-lock deadlocks.
        const invoiceResult = await tx.query('SELECT * FROM invoices WHERE id = ? FOR UPDATE', [req.params.id]);
        if (invoiceResult.rows.length === 0) {
          const notFound = new Error('Invoice not found');
          notFound.statusCode = 404;
          throw notFound;
        }
        const invoice = invoiceResult.rows[0];

        if (idempotencyKey) {
          const existingKey = await tx.query(
            'SELECT invoice_id, response_json FROM payment_idempotency_keys WHERE idempotency_key = ? FOR UPDATE',
            [idempotencyKey]
          );
          if (existingKey.rows.length > 0) {
            if (Number(existingKey.rows[0].invoice_id) !== Number(invoice.id)) {
              const conflict = new Error('Idempotency-Key has already been used for a different invoice');
              conflict.statusCode = 409;
              throw conflict;
            }
            return { replay: true, body: JSON.parse(existingKey.rows[0].response_json) };
          }
        }

        if (invoice.status === 'cancelled') {
          const badReq = new Error('Cannot record payment on a cancelled invoice');
          badReq.statusCode = 400;
          throw badReq;
        }

        const finalAmountDec = new Decimal(invoice.final_amount || 0).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
        const currentReceivedDec = new Decimal(invoice.payment_received || 0).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
        const currentTdsDec = new Decimal(invoice.tds_deducted || 0).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
        const remainingDec = finalAmountDec.minus(currentReceivedDec).minus(currentTdsDec).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
        const totalCreditDec = amountPaidDec.plus(tdsDec).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);

        if (totalCreditDec.greaterThan(remainingDec.plus(0.01))) {
          const overpayErr = new Error(`Amount + TDS exceeds remaining balance of ₹${remainingDec.toFixed(2)}`);
          overpayErr.statusCode = 400;
          throw overpayErr;
        }

        const paymentInsert = await tx.query(
          'INSERT INTO payments (invoice_id, payment_date, amount_paid, tds_deducted, payment_method, transaction_reference, notes, created_by) VALUES (?,?,?,?,?,?,?,?)',
          [
            req.params.id,
            payDate,
            amountPaidDec.toFixed(2),
            tdsDec.toFixed(2),
            payment_method,
            transaction_reference,
            notes || null,
            req.user.userId,
          ]
        );

        const newReceivedDec = currentReceivedDec.plus(amountPaidDec).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
        const newTdsDec = currentTdsDec.plus(tdsDec).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
        const rawNewDueDec = finalAmountDec.minus(newReceivedDec).minus(newTdsDec).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
        const clampedDueDec = rawNewDueDec.greaterThan(0) ? rawNewDueDec : new Decimal(0);
        const newStatus = clampedDueDec.lessThanOrEqualTo(0.01) ? 'paid' : 'partially_paid';

        await tx.query(
          'UPDATE invoices SET payment_received=?, tds_deducted=?, payment_due=?, status=?, updated_at=CURRENT_TIMESTAMP WHERE id=?',
          [newReceivedDec.toFixed(2), newTdsDec.toFixed(2), clampedDueDec.toFixed(2), newStatus, req.params.id]
        );

        const updatedInvoice = await tx.query(
          'SELECT i.*, c.name as client_name, c.gst_number as client_gst FROM invoices i JOIN clients c ON i.client_id = c.id WHERE i.id = ?',
          [req.params.id]
        );
        const updatedInv = updatedInvoice.rows[0];

        await recordFinancialAudit(tx, {
          entityType: 'invoice',
          entityId: updatedInv.id,
          eventType: 'payment_recorded',
          amount: amountPaidDec.toFixed(2),
          payload: {
            payment_id: paymentInsert.insertId,
            amount_paid: parseFloat(amountPaidDec.toFixed(2)),
            tds_deducted: parseFloat(tdsDec.toFixed(2)),
            payment_method,
            transaction_reference,
            payment_date: payDate,
            idempotency_key: idempotencyKey,
            new_status: newStatus,
            payment_due: parseFloat(clampedDueDec.toFixed(2)),
          },
          actorId: req.user.userId,
        });

        const body = { success: true, data: updatedInv, message: 'Payment recorded successfully' };

        if (idempotencyKey) {
          await tx.query(
            'INSERT INTO payment_idempotency_keys (idempotency_key, invoice_id, payment_id, response_json) VALUES (?, ?, ?, ?)',
            [idempotencyKey, updatedInv.id, paymentInsert.insertId, JSON.stringify(body)]
          );
        }

        return { replay: false, body, updatedInv };
      });
    } catch (txErr) {
      if (txErr.code === 'ER_DUP_ENTRY' && idempotencyKey) {
        const existingRes = await query(
          'SELECT response_json FROM payment_idempotency_keys WHERE idempotency_key = ?',
          [idempotencyKey]
        );
        if (existingRes.rows.length > 0) {
          return res.json(JSON.parse(existingRes.rows[0].response_json));
        }
      }
      throw txErr;
    }

    if (txOutcome.replay) {
      return res.json(txOutcome.body);
    }

    const updatedInv = txOutcome.updatedInv;
    const amountPaidNum = parseFloat(amountPaidDec.toFixed(2));
    const tdsNum = parseFloat(tdsDec.toFixed(2));

    // Auto-save Payment Receipt statement after transaction commit
    saveStatement({
      domain: 'invoice',
      statement_number: `PMT-${updatedInv.invoice_number}-${payDate}`,
      title: `Payment Receipt: ${updatedInv.client_name} - ₹${amountPaidNum.toLocaleString()}`,
      reference_id: updatedInv.id,
      reference_type: 'payment',
      statement_data: {
        invoice_number: updatedInv.invoice_number,
        client_name: updatedInv.client_name,
        amount_paid: amountPaidNum,
        tds_deducted: tdsNum,
        payment_method,
        transaction_reference,
        payment_date: payDate,
        invoice_total: updatedInv.final_amount,
        total_received: updatedInv.payment_received,
        total_tds: updatedInv.tds_deducted,
        remaining_due: updatedInv.payment_due,
        status: updatedInv.status,
      },
      total_amount: amountPaidNum,
      party_name: updatedInv.client_name,
      party_id: updatedInv.client_id,
      generated_by: req.user.userId,
    });

    // Auto-save TDS Certificate if TDS was deducted
    if (tdsNum > 0) {
      saveStatement({
        domain: 'tds',
        statement_number: `TDS-${updatedInv.client_name.replace(/\s+/g, '_')}-${payDate}`,
        title: `TDS Certificate: ${updatedInv.client_name} - ₹${tdsNum.toLocaleString()}`,
        reference_id: updatedInv.id,
        reference_type: 'payment',
        statement_data: {
          invoice_number: updatedInv.invoice_number,
          client_name: updatedInv.client_name,
          client_gst: updatedInv.client_gst,
          payment_amount: amountPaidNum,
          tds_amount: tdsNum,
          payment_method,
          transaction_reference,
          payment_date: payDate,
        },
        total_amount: amountPaidNum,
        tax_amount: tdsNum,
        party_name: updatedInv.client_name,
        party_id: updatedInv.client_id,
        generated_by: req.user.userId,
      });
    }

    res.json(txOutcome.body);
  } catch (error) {
    if (error.statusCode) {
      return res.status(error.statusCode).json({ success: false, message: error.message });
    }
    logError(error, typeof req !== 'undefined' ? req : {}, { feature: 'invoices' });
    logger.error('Record payment error:', error);
    res.status(500).json({ success: false, message: 'Failed to record payment' });
  }
});

// POST /api/invoices/calculate
router.post('/calculate', async (req, res) => {
  try {
    const {
      client_id,
      billing_period_start,
      billing_period_end,
      discount_amount = 0,
      is_rcm_applicable = false,
      tax_type,
      tax_rate,
    } = req.body;
    const clientResult = await query('SELECT monthly_rate FROM clients WHERE id = ?', [client_id]);
    if (clientResult.rows.length === 0) {
      return res.status(404).json({ success: false, message: 'Client not found' });
    }
    const amounts = calculateInvoiceAmounts(
      clientResult.rows[0].monthly_rate,
      billing_period_start,
      billing_period_end,
      tax_type,
      discount_amount || 0,
      Boolean(is_rcm_applicable),
      { tax_rate }
    );
    res.json({ success: true, data: amounts });
  } catch (error) {
    if (error.statusCode) {
      return res.status(error.statusCode).json({ success: false, message: error.message });
    }
    logError(error, typeof req !== 'undefined' ? req : {}, { feature: 'invoices' });
    res.status(500).json({ success: false, message: 'Calculation failed' });
  }
});

// DELETE /api/invoices/:id
router.delete('/:id', async (req, res) => {
  try {
    await withTransaction(async (tx) => {
      const invRes = await tx.query('SELECT id, invoice_number, final_amount FROM invoices WHERE id = ? FOR UPDATE', [req.params.id]);
      if (invRes.rows.length === 0) {
        const notFound = new Error('Invoice not found');
        notFound.statusCode = 404;
        throw notFound;
      }

      const paymentCount = await tx.query('SELECT COUNT(*) AS count FROM payments WHERE invoice_id = ?', [req.params.id]);
      if (Number(paymentCount.rows[0].count) > 0) {
        const conflict = new Error('Cannot delete an invoice with recorded payments. Cancel the invoice instead.');
        conflict.statusCode = 400;
        throw conflict;
      }

      await tx.query('DELETE FROM invoices WHERE id = ?', [req.params.id]);

      await recordFinancialAudit(tx, {
        entityType: 'invoice',
        entityId: Number(req.params.id),
        eventType: 'invoice_deleted',
        amount: invRes.rows[0].final_amount,
        payload: { invoice_number: invRes.rows[0].invoice_number },
        actorId: req.user.userId,
      });
    });

    res.json({ success: true, message: 'Invoice deleted successfully' });
  } catch (error) {
    if (error.statusCode) {
      return res.status(error.statusCode).json({ success: false, message: error.message });
    }
    logError(error, typeof req !== 'undefined' ? req : {}, { feature: 'invoices' });
    logger.error('Delete invoice error:', error);
    res.status(500).json({ success: false, message: 'Failed to delete invoice' });
  }
});

// GET /api/invoices/:id/pdf
router.get('/:id/pdf', async (req, res) => {
  try {
    const result = await query(
      `SELECT i.*, c.name, c.address, c.city, c.state, c.postal_code, c.email, c.phone, c.gst_number
       FROM invoices i
       JOIN clients c ON i.client_id = c.id
       WHERE i.id = ?`,
      [req.params.id]
    );

    if (result.rows.length === 0) {
      return res.status(404).json({ success: false, message: 'Invoice not found' });
    }

    const invoice = result.rows[0];
    const client = {
      name: invoice.name,
      address: invoice.address,
      city: invoice.city,
      state: invoice.state,
      postal_code: invoice.postal_code,
      email: invoice.email,
      phone: invoice.phone,
      gst_number: invoice.gst_number
    };

    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="Invoice-${invoice.invoice_number}.pdf"`);

    const agencySetting = await query("SELECT setting_value FROM system_settings WHERE setting_key = 'agency_settings'");
    const agencySettings = agencySetting.rows.length > 0 ? JSON.parse(agencySetting.rows[0].setting_value) : null;

    generateInvoicePDF(invoice, client, agencySettings,
      (chunk) => res.write(chunk),
      () => res.end()
    );
  } catch (error) {
    logError(error, typeof req !== 'undefined' ? req : {}, { feature: 'invoices' });
    logger.error('Generate invoice PDF error:', error);
    if (!res.headersSent) {
      res.status(500).json({ success: false, message: 'Failed to generate PDF' });
    }
  }
});

// POST /api/invoices/:id/email
router.post('/:id/email', async (req, res) => {
  try {
    const result = await query(
      `SELECT i.*, c.name as client_name, c.email as client_email
       FROM invoices i
       JOIN clients c ON i.client_id = c.id
       WHERE i.id = ?`,
      [req.params.id]
    );

    if (result.rows.length === 0) {
      return res.status(404).json({ success: false, message: 'Invoice not found' });
    }

    const invoice = result.rows[0];

    if (!invoice.client_email) {
      return res.status(400).json({ success: false, message: 'Client has no email address configured' });
    }

    // Fetch template from system_settings
    const settingResult = await query("SELECT setting_value FROM system_settings WHERE setting_key = 'invoice_email_template'");
    let template = settingResult.rows.length > 0 ? settingResult.rows[0].setting_value : '';

    if (!template) {
      // Fallback template
      template = `
      <div style="font-family: sans-serif; max-width: 600px; margin: 0 auto; color: #333;">
        <h2 style="color: #0f766e;">Invoice {{invoice_number}}</h2>
        <p>Dear {{client_name}},</p>
        <p>Please find the details of your latest invoice below:</p>
        
        <table style="width: 100%; border-collapse: collapse; margin-top: 20px; margin-bottom: 20px;">
          <tr style="border-bottom: 1px solid #ddd;">
            <td style="padding: 10px 0; font-weight: bold;">Billing Period:</td>
            <td style="padding: 10px 0; text-align: right;">{{billing_period}}</td>
          </tr>
          <tr style="border-bottom: 1px solid #ddd;">
            <td style="padding: 10px 0; font-weight: bold;">Subtotal:</td>
            <td style="padding: 10px 0; text-align: right;">₹{{subtotal}}</td>
          </tr>
          <tr style="border-bottom: 1px solid #ddd;">
            <td style="padding: 10px 0; font-weight: bold;">Tax ({{tax_rate}}%):</td>
            <td style="padding: 10px 0; text-align: right;">₹{{tax_amount}}</td>
          </tr>
          <tr style="border-bottom: 2px solid #0f766e; background-color: #f0fdfa;">
            <td style="padding: 12px 10px; font-weight: bold; font-size: 16px;">Total Amount:</td>
            <td style="padding: 12px 10px; text-align: right; font-weight: bold; font-size: 16px; color: #0f766e;">₹{{total_amount}}</td>
          </tr>
        </table>
        
        <p style="margin-top: 30px;">Amount Due: <strong>₹{{amount_due}}</strong></p>
        <p>Due Date: <strong>{{due_date}}</strong></p>
        
        <p style="margin-top: 40px; font-size: 12px; color: #777;">Thank you for your business!<br>Security Agency Administration</p>
      </div>
      `;
    }

    // Replace placeholders
    const billingPeriodStr = `${new Date(invoice.billing_period_start).toLocaleDateString()} to ${new Date(invoice.billing_period_end).toLocaleDateString()}`;
    const emailHtml = template
      .replace(/{{client_name}}/g, invoice.client_name)
      .replace(/{{invoice_number}}/g, invoice.invoice_number)
      .replace(/{{billing_period}}/g, billingPeriodStr)
      .replace(/{{subtotal}}/g, parseFloat(invoice.amount_subtotal).toLocaleString('en-IN'))
      .replace(/{{tax_rate}}/g, invoice.tax_rate)
      .replace(/{{tax_amount}}/g, parseFloat(invoice.tax_amount).toLocaleString('en-IN'))
      .replace(/{{total_amount}}/g, parseFloat(invoice.final_amount).toLocaleString('en-IN'))
      .replace(/{{amount_due}}/g, parseFloat(invoice.payment_due).toLocaleString('en-IN'))
      .replace(/{{due_date}}/g, new Date(invoice.due_date).toLocaleDateString());

    const client = {
      name: invoice.client_name,
      address: invoice.address,
      city: invoice.city,
      state: invoice.state,
      postal_code: invoice.postal_code,
      email: invoice.client_email,
      phone: invoice.phone,
      gst_number: invoice.gst_number
    };

    const agencySetting = await query("SELECT setting_value FROM system_settings WHERE setting_key = 'agency_settings'");
    const agencySettings = agencySetting.rows.length > 0 ? JSON.parse(agencySetting.rows[0].setting_value) : null;

    // Generate PDF to memory buffer
    const chunks = [];
    await new Promise((resolve, reject) => {
      try {
        generateInvoicePDF(invoice, client, agencySettings,
          (chunk) => chunks.push(chunk),
          () => resolve()
        );
      } catch (err) {
    logError(err, typeof req !== 'undefined' ? req : {}, { feature: 'invoices' });
        reject(err);
      }
    });
    
    const pdfBuffer = Buffer.concat(chunks);

    try {
      await sendEmail({
        to: invoice.client_email,
        subject: `Invoice ${invoice.invoice_number} from Security Agency`,
        html: emailHtml,
        text: `Invoice ${invoice.invoice_number} is ready. Total amount: ₹${invoice.final_amount}. Amount due: ₹${invoice.payment_due}. Due date: ${new Date(invoice.due_date).toLocaleDateString()}.`,
        attachments: [
          {
            filename: `Invoice-${invoice.invoice_number}.pdf`,
            content: pdfBuffer,
            contentType: 'application/pdf'
          }
        ]
      });
      res.json({ success: true, message: 'Invoice sent successfully' });
    } catch (emailErr) {
    logError(emailErr, typeof req !== 'undefined' ? req : {}, { feature: 'invoices' });
      res.status(500).json({ success: false, message: `Email failed: ${emailErr.message}` });
    }
  } catch (error) {
    logError(error, typeof req !== 'undefined' ? req : {}, { feature: 'invoices' });
    logger.error('Email invoice error:', error);
    res.status(500).json({ success: false, message: 'Failed to send invoice email' });
  }
});

// POST /api/invoices/event (Direct Event Invoicing)
router.post('/event', async (req, res) => {
  try {
    const {
      client_name, phone, email, address, city, state, gst_number,
      guards_count, rate_per_guard, days_worked,
      tax_type, tax_rate, discount_amount = 0, is_rcm_applicable = false, notes = null,
    } = req.body;

    if (!client_name || !guards_count || !rate_per_guard || !days_worked) {
      return res.status(400).json({ success: false, message: 'Client name, guards count, rate, and days are required' });
    }

    const guardsDec = new Decimal(guards_count);
    const rateDec = new Decimal(rate_per_guard);
    const daysDec = new Decimal(days_worked);
    if (guardsDec.lessThanOrEqualTo(0) || rateDec.lessThanOrEqualTo(0) || daysDec.lessThanOrEqualTo(0)) {
      return res.status(400).json({ success: false, message: 'Guards count, rate, and days must be positive numbers' });
    }

    const subtotalDec = guardsDec.times(rateDec).times(daysDec).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
    const totals = calculateTaxAndTotals({
      subtotal: subtotalDec,
      discount_amount: discount_amount || 0,
      tax_type,
      tax_rate,
      is_rcm_applicable: Boolean(is_rcm_applicable),
    });

    const inv_date = new Date().toISOString().split('T')[0];
    const dueDays = parseInt(process.env.INVOICE_DUE_DAYS, 10) || 30;
    const due_date = addDaysIso(inv_date, dueDays);

    const createdInvoice = await withTransaction(async (tx) => {
      // 1. Find or create client
      let client_id;
      const clientCheck = await tx.query(
        "SELECT id FROM clients WHERE name = ? OR (phone = ? AND phone IS NOT NULL AND phone != '')",
        [client_name, phone || null]
      );

      if (clientCheck.rows.length > 0) {
        client_id = clientCheck.rows[0].id;
      } else {
        const newClient = await tx.query(
          `INSERT INTO clients (name, address, city, state, email, phone, gst_number, monthly_rate, contract_start_date)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, CURDATE())`,
          [
            client_name,
            address || 'N/A',
            city || 'N/A',
            state || 'Gujarat',
            email || null,
            phone || null,
            gst_number || null,
            rateDec.times(30).toFixed(2),
          ]
        );
        client_id = newClient.insertId;
      }

      const invoice_number = await generateInvoiceNumberAtomic(tx, inv_date);

      const result = await tx.query(
        `INSERT INTO invoices (
          invoice_number, client_id, invoice_date, due_date,
          billing_period_start, billing_period_end,
          amount_subtotal, discount_amount, tax_rate, tax_amount,
          total_amount, final_amount, payment_due,
          tax_type, cgst_amount, sgst_amount, igst_amount, is_rcm_applicable,
          duty_days_worked, is_ad_hoc, notes, created_by
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`,
        [
          invoice_number, client_id, inv_date, due_date, inv_date, inv_date,
          totals.amount_subtotal, totals.discount_amount, totals.tax_rate, totals.tax_amount,
          totals.total_amount, totals.final_amount, totals.final_amount,
          totals.tax_type, totals.cgst_amount, totals.sgst_amount, totals.igst_amount, totals.is_rcm_applicable,
          Number(days_worked), notes || null, req.user.userId,
        ]
      );

      const createdEvent = await tx.query('SELECT * FROM invoices WHERE id = ?', [result.insertId]);
      const created = createdEvent.rows[0];

      await recordFinancialAudit(tx, {
        entityType: 'invoice',
        entityId: created.id,
        eventType: 'event_invoice_created',
        amount: totals.final_amount,
        payload: {
          invoice_number,
          client_id,
          guards_count: Number(guards_count),
          rate_per_guard: Number(rate_per_guard),
          days_worked: Number(days_worked),
          tax_type: totals.tax_type,
          tax_rate: totals.tax_rate,
          tax_amount: totals.tax_amount,
          final_amount: totals.final_amount,
        },
        actorId: req.user.userId,
      });

      return created;
    });

    res.status(201).json({ success: true, message: 'Event invoice generated', data: createdInvoice });
  } catch (error) {
    if (error.statusCode) {
      return res.status(error.statusCode).json({ success: false, message: error.message });
    }
    if (error.code === 'ER_DUP_ENTRY') {
      return res.status(409).json({ success: false, message: 'Duplicate invoice number conflict' });
    }
    logError(error, typeof req !== 'undefined' ? req : {}, { feature: 'invoices' });
    logger.error('Event invoice error:', error);
    res.status(500).json({ success: false, message: 'Failed to generate event invoice' });
  }
});

// PUT /api/invoices/:id (Edit Invoice)
router.put('/:id', async (req, res) => {
  try {
    const {
      amount_subtotal, discount_amount, tax_type, tax_rate, is_rcm_applicable,
      due_date, notes, duty_days_worked,
    } = req.body;

    const updatedInvoice = await withTransaction(async (tx) => {
      const invoiceCheck = await tx.query('SELECT * FROM invoices WHERE id = ? FOR UPDATE', [req.params.id]);
      if (invoiceCheck.rows.length === 0) {
        const notFound = new Error('Invoice not found');
        notFound.statusCode = 404;
        throw notFound;
      }
      const invoice = invoiceCheck.rows[0];

      const sub = amount_subtotal !== undefined ? amount_subtotal : invoice.amount_subtotal;
      const disc = discount_amount !== undefined ? discount_amount : (invoice.discount_amount || 0);
      const effectiveTaxType = tax_type !== undefined ? tax_type : invoice.tax_type;
      const effectiveTaxRate = tax_rate !== undefined ? tax_rate : invoice.tax_rate;
      const applyRcm = is_rcm_applicable === undefined ? Boolean(invoice.is_rcm_applicable) : Boolean(is_rcm_applicable);

      const totals = calculateTaxAndTotals({
        subtotal: sub,
        discount_amount: disc,
        tax_type: effectiveTaxType,
        tax_rate: effectiveTaxRate,
        is_rcm_applicable: applyRcm,
      });

      const receivedDec = new Decimal(invoice.payment_received || 0).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
      const tdsDec = new Decimal(invoice.tds_deducted || 0).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
      const finalDec = new Decimal(totals.final_amount).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
      const rawDueDec = finalDec.minus(receivedDec).minus(tdsDec).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
      const clampedDueDec = rawDueDec.greaterThan(0) ? rawDueDec : new Decimal(0);

      let status = invoice.status;
      if (status !== 'cancelled') {
        if (clampedDueDec.lessThanOrEqualTo(0.01) && (receivedDec.plus(tdsDec).greaterThan(0) || finalDec.equals(0))) {
          status = 'paid';
        } else if (clampedDueDec.lessThan(finalDec) && clampedDueDec.greaterThan(0.01)) {
          status = 'partially_paid';
        } else if (receivedDec.plus(tdsDec).equals(0) && (status === 'paid' || status === 'partially_paid')) {
          status = 'sent';
        }
      }

      await tx.query(
        `UPDATE invoices SET
          amount_subtotal = ?, discount_amount = ?, tax_rate = ?, tax_amount = ?,
          total_amount = ?, final_amount = ?, payment_due = ?,
          tax_type = ?, cgst_amount = ?, sgst_amount = ?, igst_amount = ?,
          is_rcm_applicable = ?, due_date = ?, notes = ?, duty_days_worked = ?,
          status = ?, updated_at = CURRENT_TIMESTAMP
         WHERE id = ?`,
        [
          totals.amount_subtotal, totals.discount_amount, totals.tax_rate, totals.tax_amount,
          totals.total_amount, totals.final_amount, parseFloat(clampedDueDec.toFixed(2)),
          totals.tax_type, totals.cgst_amount, totals.sgst_amount, totals.igst_amount,
          totals.is_rcm_applicable,
          due_date !== undefined ? due_date : invoice.due_date,
          notes !== undefined ? notes : invoice.notes,
          duty_days_worked !== undefined ? duty_days_worked : invoice.duty_days_worked,
          status,
          req.params.id,
        ]
      );

      const updatedRes = await tx.query('SELECT * FROM invoices WHERE id = ?', [req.params.id]);
      const updated = updatedRes.rows[0];

      await recordFinancialAudit(tx, {
        entityType: 'invoice',
        entityId: updated.id,
        eventType: 'invoice_updated',
        amount: totals.final_amount,
        payload: {
          previous_final_amount: invoice.final_amount,
          new_final_amount: totals.final_amount,
          tax_type: totals.tax_type,
          tax_rate: totals.tax_rate,
          tax_amount: totals.tax_amount,
          payment_due: parseFloat(clampedDueDec.toFixed(2)),
          status,
        },
        actorId: req.user.userId,
      });

      return updated;
    });

    res.json({ success: true, message: 'Invoice updated successfully', data: updatedInvoice });
  } catch (error) {
    if (error.statusCode) {
      return res.status(error.statusCode).json({ success: false, message: error.message });
    }
    logError(error, typeof req !== 'undefined' ? req : {}, { feature: 'invoices' });
    logger.error('Update invoice error:', error);
    res.status(500).json({ success: false, message: 'Failed to update invoice' });
  }
});

module.exports = router;
