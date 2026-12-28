/**
 * src/services/invoicing/recurringInvoices.js
 *
 * Manages recurring invoice templates, scheduling, and transactional
 * idempotent invoice generation backed by the shared invoice calculator
 * and atomic FY sequence numbering.
 */

const { query, withTransaction } = require('../../database/connection');
const { calculateNextDate, today } = require('../utils/dateCalculator');
const { calculateInvoiceAmounts, parseIsoDateStrict } = require('./invoiceCalculator');
const {
  generateInvoiceNumberAtomic,
  recordFinancialAudit,
  addDaysIso,
} = require('./invoiceService');
const logger = require('../../utils/logger');

function toIsoDateString(value) {
  if (!value) return null;
  if (typeof value === 'string') return value.slice(0, 10);
  if (value instanceof Date) return value.toISOString().slice(0, 10);
  return String(value).slice(0, 10);
}

function makeHttpError(statusCode, errorCode, message) {
  const err = new Error(message);
  err.statusCode = statusCode;
  err.errorCode = errorCode;
  return err;
}

class RecurringInvoiceService {
  /**
   * Create a new recurring invoice template.
   */
  async create(data, userId) {
    const {
      client_id,
      monthly_rate,
      tax_type = 'cgst_sgst',
      discount_amount = 0,
      is_rcm_applicable = false,
      frequency = 'monthly',
      start_date,
      end_date = null,
      auto_generate = true,
      reminder_days = 5,
      invoice_description = null,
      invoice_notes = null,
    } = data;

    const cleanStart = toIsoDateString(start_date);
    const cleanEnd = end_date ? toIsoDateString(end_date) : null;

    const result = await query(
      `INSERT INTO recurring_invoices
        (client_id, monthly_rate, tax_type, discount_amount, is_rcm_applicable,
         frequency, start_date, end_date, next_invoice_date, auto_generate,
         reminder_days, invoice_description, invoice_notes, status, created_by)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', ?)`,
      [
        client_id, monthly_rate, tax_type, discount_amount, is_rcm_applicable,
        frequency, cleanStart, cleanEnd, cleanStart, auto_generate,
        reminder_days, invoice_description, invoice_notes, userId,
      ]
    );

    const newId = result.insertId;
    if (newId) {
      await this._log(newId, null, 'CREATED', `Recurring invoice created with ${frequency} frequency`);
    }

    return this.findById(newId);
  }

  /**
   * Find a recurring invoice by ID.
   */
  async findById(id) {
    const result = await query(
      `SELECT ri.*, c.name as client_name, c.email as client_email,
              c.monthly_rate as client_monthly_rate, c.city as client_city,
              u.full_name as created_by_name
       FROM recurring_invoices ri
       JOIN clients c ON ri.client_id = c.id
       LEFT JOIN users u ON ri.created_by = u.id
       WHERE ri.id = ?`,
      [id]
    );
    return result.rows[0] || null;
  }

  /**
   * List all recurring invoices with filters.
   */
  async findAll(filters = {}) {
    const { client_id, status, frequency, page = 1, limit = 50 } = filters;

    const conditions = [];
    const params = [];

    if (client_id) { conditions.push('ri.client_id = ?'); params.push(client_id); }
    if (status) { conditions.push('ri.status = ?'); params.push(status); }
    if (frequency) { conditions.push('ri.frequency = ?'); params.push(frequency); }

    const where = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
    const offset = (parseInt(page, 10) - 1) * parseInt(limit, 10);

    const result = await query(
      `SELECT ri.*, c.name as client_name, c.email as client_email
       FROM recurring_invoices ri
       JOIN clients c ON ri.client_id = c.id
       ${where}
       ORDER BY ri.next_invoice_date ASC, ri.created_at DESC
       LIMIT ? OFFSET ?`,
      [...params, parseInt(limit, 10), offset]
    );

    const countResult = await query(
      `SELECT COUNT(*) as count FROM recurring_invoices ri ${where}`,
      params
    );

    return {
      data: result.rows,
      pagination: {
        total: parseInt(countResult.rows[0].count, 10),
        page: parseInt(page, 10),
        limit: parseInt(limit, 10),
      },
    };
  }

  /**
   * Update a recurring invoice template.
   */
  async update(id, data) {
    const existing = await this.findById(id);
    if (!existing) throw makeHttpError(404, 'NOT_FOUND', 'Recurring invoice not found');

    const fields = [];
    const params = [];

    const allowedFields = [
      'monthly_rate', 'tax_type', 'discount_amount', 'is_rcm_applicable',
      'frequency', 'end_date', 'auto_generate', 'reminder_days',
      'invoice_description', 'invoice_notes',
    ];

    for (const field of allowedFields) {
      if (data[field] !== undefined) {
        fields.push(`${field} = ?`);
        params.push(field === 'end_date' && data[field] ? toIsoDateString(data[field]) : data[field]);
      }
    }

    if (fields.length === 0) return existing;

    fields.push('updated_at = CURRENT_TIMESTAMP');
    params.push(id);

    await query(
      `UPDATE recurring_invoices SET ${fields.join(', ')} WHERE id = ?`,
      params
    );

    await this._log(id, null, 'UPDATED', `Fields updated: ${Object.keys(data).join(', ')}`);

    return this.findById(id);
  }

  /**
   * Delete a recurring invoice (soft: set status to cancelled).
   */
  async delete(id) {
    const existing = await this.findById(id);
    if (!existing) throw makeHttpError(404, 'NOT_FOUND', 'Recurring invoice not found');

    await query(
      `UPDATE recurring_invoices SET status = 'cancelled', updated_at = CURRENT_TIMESTAMP WHERE id = ?`,
      [id]
    );

    await this._log(id, null, 'CANCELLED', 'Recurring invoice cancelled');
    return { success: true, message: 'Recurring invoice cancelled' };
  }

  /**
   * Pause a recurring invoice.
   */
  async pause(id) {
    const existing = await this.findById(id);
    if (!existing) throw makeHttpError(404, 'NOT_FOUND', 'Recurring invoice not found');
    if (existing.status !== 'active') throw makeHttpError(400, 'INVALID_STATUS', 'Only active recurring invoices can be paused');

    await query(
      `UPDATE recurring_invoices SET status = 'paused', updated_at = CURRENT_TIMESTAMP WHERE id = ?`,
      [id]
    );

    await this._log(id, null, 'PAUSED', 'Recurring invoice paused');
    return this.findById(id);
  }

  /**
   * Resume a paused recurring invoice.
   */
  async resume(id) {
    const existing = await this.findById(id);
    if (!existing) throw makeHttpError(404, 'NOT_FOUND', 'Recurring invoice not found');
    if (existing.status !== 'paused') throw makeHttpError(400, 'INVALID_STATUS', 'Only paused recurring invoices can be resumed');

    const nextDate = calculateNextDate(today(), existing.frequency);

    await query(
      `UPDATE recurring_invoices
       SET status = 'active', next_invoice_date = ?, updated_at = CURRENT_TIMESTAMP
       WHERE id = ?`,
      [nextDate, id]
    );

    await this._log(id, null, 'RESUMED', `Recurring invoice resumed, next date: ${nextDate}`);
    return this.findById(id);
  }

  /**
   * Generate an invoice atomically and idempotently from a recurring template.
   * Locks the template row, checks for duplicate billing period, calculates
   * amounts via the shared invoiceCalculator, assigns an atomic FY invoice number,
   * inserts invoice + recurring log + financial audit, and advances next_invoice_date
   * inside one transaction.
   */
  async generateInvoice(id, options = {}) {
    const todayDate = options.invoiceDate ? toIsoDateString(options.invoiceDate) : today();

    try {
      return await withTransaction(async (tx) => {
        const lockRes = await tx.query(
          `SELECT * FROM recurring_invoices WHERE id = ? FOR UPDATE`,
          [id]
        );
        if (lockRes.rows.length === 0) {
          throw makeHttpError(404, 'NOT_FOUND', 'Recurring invoice not found');
        }
        const recurring = lockRes.rows[0];
        if (recurring.status === 'cancelled') {
          throw makeHttpError(400, 'CANCELLED_TEMPLATE', 'Cannot generate from cancelled recurring invoice');
        }

        const billingStart = toIsoDateString(recurring.next_invoice_date);
        if (options.expectedBillingStart && billingStart !== toIsoDateString(options.expectedBillingStart)) {
          throw makeHttpError(
            409,
            'BILLING_PERIOD_ALREADY_GENERATED',
            `Billing period ${toIsoDateString(options.expectedBillingStart)} was already processed (next due: ${billingStart})`
          );
        }
        const billingEnd = this._calculateBillingEnd(billingStart, recurring.frequency);

        const dupRes = await tx.query(
          `SELECT id, generated_invoice_id
           FROM recurring_invoice_log
           WHERE recurring_invoice_id = ?
             AND billing_period_start = ?
             AND billing_period_end = ?
           LIMIT 1`,
          [id, billingStart, billingEnd]
        );
        if (dupRes.rows.length > 0) {
          throw makeHttpError(
            409,
            'BILLING_PERIOD_ALREADY_GENERATED',
            `Invoice already generated for period ${billingStart} to ${billingEnd}`
          );
        }

        const amounts = calculateInvoiceAmounts(
          recurring.monthly_rate,
          billingStart,
          billingEnd,
          recurring.tax_type,
          recurring.discount_amount || 0,
          Boolean(recurring.is_rcm_applicable)
        );

        const invoiceNumber = await generateInvoiceNumberAtomic(tx, todayDate);
        const dueDate = addDaysIso(todayDate, 15);

        const invoiceResult = await tx.query(
          `INSERT INTO invoices
            (client_id, invoice_number, invoice_date, due_date, billing_period_start, billing_period_end,
             amount_subtotal, tax_rate, tax_amount, total_amount, discount_amount, final_amount,
             payment_received, payment_due, tax_type, cgst_amount, sgst_amount, igst_amount,
             is_rcm_applicable, status, recurring_invoice_id, is_recurring, notes, created_by)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?, ?, 'draft', ?, 1, ?, ?)`,
          [
            recurring.client_id,
            invoiceNumber,
            todayDate,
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
            id,
            recurring.invoice_notes || recurring.invoice_description || null,
            options.actorId || recurring.created_by || null,
          ]
        );

        const generatedInvoiceId = invoiceResult.insertId;

        await tx.query(
          `INSERT INTO recurring_invoice_log
            (recurring_invoice_id, generated_invoice_id, billing_period_start, billing_period_end, action, details)
           VALUES (?, ?, ?, ?, 'INVOICE_GENERATED', ?)`,
          [
            id,
            generatedInvoiceId,
            billingStart,
            billingEnd,
            `Invoice ${invoiceNumber} generated for period ${billingStart} to ${billingEnd}, amount: Rs. ${amounts.final_amount}`,
          ]
        );

        const nextDate = calculateNextDate(billingStart, recurring.frequency);
        const endDateStr = recurring.end_date ? toIsoDateString(recurring.end_date) : null;
        const newStatus = endDateStr && nextDate > endDateStr ? 'expired' : 'active';

        await tx.query(
          `UPDATE recurring_invoices
           SET next_invoice_date = ?, last_invoice_date = ?, status = ?, updated_at = CURRENT_TIMESTAMP
           WHERE id = ?`,
          [nextDate, todayDate, newStatus, id]
        );

        await recordFinancialAudit(tx, {
          entityType: 'invoice',
          entityId: generatedInvoiceId,
          eventType: 'recurring_invoice_created',
          amount: amounts.final_amount,
          payload: {
            recurring_invoice_id: id,
            invoice_number: invoiceNumber,
            billing_period_start: billingStart,
            billing_period_end: billingEnd,
            tax_type: amounts.tax_type,
            tax_rate: amounts.tax_rate,
          },
          actorId: options.actorId || recurring.created_by || null,
        });

        return {
          recurring_invoice_id: id,
          generated_invoice_id: generatedInvoiceId,
          invoice_number: invoiceNumber,
          amount: amounts.final_amount,
          amounts,
          billing_period: { start: billingStart, end: billingEnd },
          next_invoice_date: nextDate,
          status: newStatus,
        };
      });
    } catch (err) {
      if (err.code === 'ER_DUP_ENTRY' && String(err.message || '').includes('uq_recurring_billing_period')) {
        throw makeHttpError(409, 'BILLING_PERIOD_ALREADY_GENERATED', 'Invoice already generated for this billing period');
      }
      throw err;
    }
  }

  /**
   * Get all recurring invoices due for generation (used by cron job).
   */
  async getDueForGeneration() {
    const todayStr = today();
    const result = await query(
      `SELECT ri.*, c.name as client_name, c.email as client_email
       FROM recurring_invoices ri
       JOIN clients c ON ri.client_id = c.id
       WHERE ri.status = 'active'
         AND ri.auto_generate = 1
         AND ri.next_invoice_date <= ?
         AND (ri.end_date IS NULL OR ri.end_date >= ?)`,
      [todayStr, todayStr]
    );
    return result.rows;
  }

  /**
   * Get recurring invoices due for reminder emails.
   */
  async getDueForReminder() {
    const result = await query(
      `SELECT ri.*, c.name as client_name, c.email as client_email
       FROM recurring_invoices ri
       JOIN clients c ON ri.client_id = c.id
       WHERE ri.status = 'active'
         AND ri.reminder_days > 0
         AND DATE_SUB(ri.next_invoice_date, INTERVAL ri.reminder_days DAY) <= CURDATE()
         AND ri.next_invoice_date > CURDATE()`,
      []
    );
    return result.rows;
  }

  /**
   * Get generation history for a recurring invoice.
   */
  async getHistory(id, limit = 20) {
    const result = await query(
      `SELECT ril.*, i.invoice_number, i.final_amount, i.status as invoice_status
       FROM recurring_invoice_log ril
       LEFT JOIN invoices i ON ril.generated_invoice_id = i.id
       WHERE ril.recurring_invoice_id = ?
       ORDER BY ril.created_at DESC
       LIMIT ?`,
      [id, limit]
    );
    return result.rows;
  }

  /**
   * Get dashboard stats for recurring invoices.
   */
  async getDashboardStats() {
    const stats = await query(
      `SELECT
         COUNT(*) as total,
         SUM(CASE WHEN status = 'active' THEN 1 ELSE 0 END) as active,
         SUM(CASE WHEN status = 'paused' THEN 1 ELSE 0 END) as paused,
         SUM(CASE WHEN status = 'expired' THEN 1 ELSE 0 END) as expired,
         SUM(CASE WHEN status = 'active' THEN monthly_rate ELSE 0 END) as monthly_recurring_revenue
       FROM recurring_invoices
       WHERE status != 'cancelled'`
    );

    const upcoming = await query(
      `SELECT ri.id, ri.next_invoice_date, ri.monthly_rate, ri.frequency,
              c.name as client_name
       FROM recurring_invoices ri
       JOIN clients c ON ri.client_id = c.id
       WHERE ri.status = 'active'
         AND ri.next_invoice_date <= DATE_ADD(CURDATE(), INTERVAL 7 DAY)
       ORDER BY ri.next_invoice_date ASC
       LIMIT 10`
    );

    return {
      ...stats.rows[0],
      upcoming_invoices: upcoming.rows,
    };
  }

  /**
   * Calculate billing period end date in UTC to avoid timezone off-by-one shifts.
   */
  _calculateBillingEnd(startDate, frequency) {
    const clean = toIsoDateString(startDate);
    const { y, m, d } = parseIsoDateStrict(clean, 'billing_period_start');
    let end;
    switch (frequency) {
      case 'weekly':
        end = new Date(Date.UTC(y, m - 1, d + 6));
        break;
      case 'biweekly':
        end = new Date(Date.UTC(y, m - 1, d + 13));
        break;
      case 'monthly':
        end = new Date(Date.UTC(y, m, 0));
        break;
      case 'quarterly':
        end = new Date(Date.UTC(y, m + 2, 0));
        break;
      case 'yearly':
        end = new Date(Date.UTC(y + 1, m - 1, 0));
        break;
      default:
        end = new Date(Date.UTC(y, m, 0));
    }
    return end.toISOString().slice(0, 10);
  }

  async _log(recurringInvoiceId, generatedInvoiceId, action, details) {
    try {
      await query(
        `INSERT INTO recurring_invoice_log (recurring_invoice_id, generated_invoice_id, action, details)
         VALUES (?, ?, ?, ?)`,
        [recurringInvoiceId, generatedInvoiceId, action, details]
      );
    } catch (err) {
      logger.error('Failed to log recurring invoice action:', err);
    }
  }
}

module.exports = new RecurringInvoiceService();
