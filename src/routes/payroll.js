const logger = require('../utils/logger.js');
const express = require('express');
const router = express.Router();
const { query, withTransaction } = require('../database/connection');
const { authMiddleware, requirePermission } = require('../middleware/auth');
const { validate, schemas } = require('../middleware/validators');
const { generatePayslipPDF } = require('../utils/payslipGenerator');
const { saveStatement } = require('../utils/statementSaver');
const { logError } = require('../utils/errorLogger');
const { logAudit } = require('../middleware/audit');
const { projectEmployeePii } = require('../utils/fieldEncryption');
const { calculatePayrollForEmployee, parsePayrollMonth } = require('../services/payroll/payrollCalculator');

router.use(authMiddleware);
router.use(requirePermission('manage_payroll'));

// Thin wrapper delegating all payroll math to the single canonical calculator.
async function calculatePayroll(employee_id, payroll_month, manual_days_worked) {
  const { breakdown } = await calculatePayrollForEmployee(employee_id, payroll_month, manual_days_worked);
  return {
    ...breakdown,
    payroll_month: breakdown.payroll_month_date,
  };
}

// GET /api/payroll
router.get('/', async (req, res) => {
  try {
    const { employee_id, month, status, page = 1, limit = 50 } = req.query;
    let conditions = [];
    let params = [];
    let pc = 1;

    if (employee_id) { conditions.push('p.employee_id = ?'); params.push(employee_id); }
    if (month) { conditions.push("DATE_FORMAT(p.payroll_month, '%Y-%m') = ?"); params.push(month); }
    if (status) { conditions.push('p.payment_status = ?'); params.push(status); }

    const where = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
    const offset = (parseInt(page, 10) - 1) * parseInt(limit, 10);

    const result = await query(
      `SELECT p.*, e.full_name as employee_name, e.employee_id as emp_id, e.designation,
        e.bank_account_number, e.bank_ifsc_code, e.bank_name
       FROM payroll p
       JOIN employees e ON p.employee_id = e.id
       ${where}
       ORDER BY p.payroll_month DESC, e.full_name ASC
       LIMIT ? OFFSET ?`,
      [...params, parseInt(limit, 10), offset]
    );

    const countResult = await query(`SELECT COUNT(*) AS count FROM payroll p ${where}`, params);

    const canReveal = req.query.reveal === 'true' && (req.user.role === 'admin' || req.user.role === 'accountant');
    if (canReveal && result.rows.length > 0) {
      logger.warn(`AUDIT: User ${req.user.userId} (${req.user.role}) revealed Bank PII in Payroll list.`);
      await logAudit(req, 'payroll', null, 'view', `Revealed employee PII in payroll list (${result.rows.length} rows)`);
    }

    const projectedRows = result.rows.map((row) => projectEmployeePii(row, { reveal: canReveal }));

    res.json({
      success: true,
      data: projectedRows,
      pagination: { total: parseInt(countResult.rows[0].count), page: parseInt(page), limit: parseInt(limit) }
    });
  } catch (error) {
    logError(error, typeof req !== 'undefined' ? req : {}, { feature: 'payroll' });
    logger.error('Get payroll error:', error);
    res.status(500).json({ success: false, message: 'Failed to fetch payroll' });
  }
});

// POST /api/payroll/calculate
router.post('/calculate', validate(schemas.generatePayroll), async (req, res) => {
  try {
    const { entries, month } = req.body;
    if (!month) {
      return res.status(400).json({ success: false, message: 'Month is required (YYYY-MM or YYYY-MM-01 format)' });
    }
    let period;
    try {
      period = parsePayrollMonth(month);
    } catch (e) {
      return res.status(400).json({ success: false, message: e.message });
    }

    const results = [];
    const errors = [];

    for (const entry of entries) {
      const { employee_id: empId, days_worked } = entry;
      try {
        const data = await calculatePayroll(empId, period.monthStart, days_worked);

        const createdRow = await withTransaction(async (tx) => {
          const existing = await tx.query(
            "SELECT id, payment_status FROM payroll WHERE employee_id = ? AND DATE_FORMAT(payroll_month, '%Y-%m') = ? FOR UPDATE",
            [empId, period.ym]
          );
          if (existing.rows.length > 0) {
            if (existing.rows[0].payment_status === 'paid') {
              throw Object.assign(new Error('Payroll already paid and locked for this month'), { statusCode: 409 });
            }
            await tx.query('UPDATE employee_ledger SET payroll_id = NULL WHERE payroll_id = ?', [existing.rows[0].id]);
            await tx.query('DELETE FROM payroll WHERE id = ?', [existing.rows[0].id]);
          }

          const inserted = await tx.query(
            `INSERT INTO payroll (employee_id, payroll_month, days_in_month, days_worked, days_absent, days_leave,
              base_salary, da_amount, hra_amount, other_allowances, gross_salary, pf_deduction, esi_deduction,
              tax_deduction, other_deductions, total_deductions, net_salary, created_by, adjustments)
             VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
            [data.employee_id, data.payroll_month, data.days_in_month, data.days_worked, data.days_absent,
              data.days_leave, data.base_salary, data.da_amount, data.hra_amount, data.other_allowances,
              data.gross_salary, data.pf_deduction, data.esi_deduction, data.tax_deduction, data.other_deductions,
              data.total_deductions, data.net_salary, req.user.userId, data.adjustments]
          );
          if (data.adjustments && JSON.parse(data.adjustments).length > 0) {
            await tx.query(
              'UPDATE employee_ledger SET payroll_id = ? WHERE employee_id = ? AND payroll_id IS NULL',
              [inserted.insertId, empId]
            );
          }
          const createdRes = await tx.query('SELECT * FROM payroll WHERE id = ?', [inserted.insertId]);
          return createdRes.rows[0];
        });

        results.push(createdRow);
      } catch (err) {
    logError(err, typeof req !== 'undefined' ? req : {}, { feature: 'payroll' });
        errors.push({ employee_id: empId, error: err.message });
      }
    }

    // Auto-save payroll statements for each processed employee
    for (const payroll of results) {
      const empRes = await query('SELECT full_name, employee_id as emp_id FROM employees WHERE id = ?', [payroll.employee_id]);
      const empName = empRes.rows.length > 0 ? empRes.rows[0].full_name : `Employee #${payroll.employee_id}`;
      const monthStr = new Date(payroll.payroll_month).toLocaleString('default', { month: 'short', year: 'numeric' });

      saveStatement({
        domain: 'payroll',
        statement_number: `PAY-${empRes.rows[0]?.emp_id || payroll.employee_id}-${month.substring(0, 7)}`,
        title: `Payslip: ${empName} - ${monthStr}`,
        reference_id: payroll.id,
        reference_type: 'payroll',
        statement_data: { ...payroll, employee_name: empName },
        total_amount: payroll.net_salary,
        period_from: payroll.payroll_month,
        period_to: payroll.payroll_month,
        party_name: empName,
        party_id: payroll.employee_id,
        generated_by: req.user.userId
      });
    }

    res.json({
      success: true,
      message: `Payroll calculated for ${results.length} employees`,
      data: results,
      errors
    });
  } catch (error) {
    logError(error, typeof req !== 'undefined' ? req : {}, { feature: 'payroll' });
    logger.error('Calculate payroll error:', error);
    res.status(500).json({ success: false, message: 'Failed to calculate payroll' });
  }
});

// PUT /api/payroll/:id/approve
router.put('/:id/approve', async (req, res) => {
  try {
    const payroll = await withTransaction(async (tx) => {
      const existing = await tx.query(
        'SELECT id, payment_status FROM payroll WHERE id = ? FOR UPDATE',
        [req.params.id]
      );
      if (existing.rows.length === 0) {
        throw Object.assign(new Error('Payroll record not found'), { statusCode: 404 });
      }
      const status = existing.rows[0].payment_status;
      if (status !== 'pending') {
        throw Object.assign(
          new Error(`Only pending payroll records can be approved (current status: ${status})`),
          { statusCode: 409 }
        );
      }
      const upd = await tx.query(
        `UPDATE payroll SET payment_status='approved', updated_at=CURRENT_TIMESTAMP
         WHERE id=? AND payment_status='pending'`,
        [req.params.id]
      );
      if (upd.rowCount === 0) {
        throw Object.assign(new Error('Payroll record state changed concurrently'), { statusCode: 409 });
      }
      const updated = await tx.query(
        `SELECT p.*, e.full_name as employee_name, e.employee_id as emp_id
         FROM payroll p JOIN employees e ON p.employee_id = e.id
         WHERE p.id = ?`,
        [req.params.id]
      );
      return updated.rows[0];
    });

    await logAudit(req, 'payroll', req.params.id, 'update', `Approved payroll #${req.params.id}`);
    res.json({ success: true, data: payroll, message: 'Payroll approved' });
  } catch (error) {
    if (error.statusCode) {
      return res.status(error.statusCode).json({ success: false, message: error.message });
    }
    logError(error, typeof req !== 'undefined' ? req : {}, { feature: 'payroll' });
    res.status(500).json({ success: false, message: 'Failed to approve payroll' });
  }
});

// PUT /api/payroll/:id/mark-paid
router.put('/:id/mark-paid', async (req, res) => {
  try {
    const { payment_date, payment_method, transaction_reference } = req.body || {};
    const payroll = await withTransaction(async (tx) => {
      const existing = await tx.query(
        'SELECT id, payment_status FROM payroll WHERE id = ? FOR UPDATE',
        [req.params.id]
      );
      if (existing.rows.length === 0) {
        throw Object.assign(new Error('Payroll record not found'), { statusCode: 404 });
      }
      const status = existing.rows[0].payment_status;
      if (status !== 'approved') {
        throw Object.assign(
          new Error(`Payroll must be approved before marking as paid (current status: ${status})`),
          { statusCode: 409 }
        );
      }

      const upd = await tx.query(
        `UPDATE payroll SET payment_status='paid', payment_date=?, payment_method=?,
          transaction_reference=?, updated_at=CURRENT_TIMESTAMP
         WHERE id=? AND payment_status='approved'`,
        [payment_date || new Date().toISOString().split('T')[0], payment_method || null, transaction_reference || null, req.params.id]
      );
      if (upd.rowCount === 0) {
        throw Object.assign(new Error('Payroll record state changed concurrently'), { statusCode: 409 });
      }
      const updated = await tx.query(
        `SELECT p.*, e.full_name as employee_name, e.employee_id as emp_id
         FROM payroll p JOIN employees e ON p.employee_id = e.id
         WHERE p.id = ?`,
        [req.params.id]
      );
      return updated.rows[0];
    });

    await logAudit(req, 'payroll', req.params.id, 'update', `Marked payroll #${req.params.id} as paid`);
    const monthStr = new Date(payroll.payroll_month).toLocaleString('default', { month: 'short', year: 'numeric' });

    // Auto-save payroll payment statement
    saveStatement({
      domain: 'payroll',
      statement_number: `PAY-PAID-${payroll.emp_id}-${payroll.payroll_month.substring(0, 7)}`,
      title: `Payslip Paid: ${payroll.employee_name} - ${monthStr}`,
      reference_id: payroll.id,
      reference_type: 'payroll_paid',
      statement_data: payroll,
      total_amount: payroll.net_salary,
      period_from: payroll.payroll_month,
      period_to: payroll.payroll_month,
      party_name: payroll.employee_name,
      party_id: payroll.employee_id,
      generated_by: req.user.userId
    });

    res.json({ success: true, data: payroll, message: 'Payroll marked as paid' });
  } catch (error) {
    if (error.statusCode) {
      return res.status(error.statusCode).json({ success: false, message: error.message });
    }
    logError(error, typeof req !== 'undefined' ? req : {}, { feature: 'payroll' });
    res.status(500).json({ success: false, message: 'Failed to update payroll status' });
  }
});

// POST /api/payroll/preview
router.post('/preview', async (req, res) => {
  try {
    // Support both single {employee_id, month} and batch {month, entries:[{employee_id, days_worked}]}
    let { employee_id, month, entries } = req.body;

    if (entries && Array.isArray(entries)) {
      // Batch preview mode
      const previews = await Promise.all(
        entries.map(e => calculatePayroll(e.employee_id, month, e.days_worked))
      );
      return res.json({ success: true, data: previews });
    }

    // Single employee mode
    const data = await calculatePayroll(employee_id, month);
    res.json({ success: true, data });
  } catch (error) {
    logError(error, typeof req !== 'undefined' ? req : {}, { feature: 'payroll' });
    res.status(400).json({ success: false, message: error.message });
  }
});

// GET /api/payroll/:id/pdf
router.get('/:id/pdf', async (req, res) => {
  try {
    const result = await query(
      `SELECT p.*, e.full_name, e.employee_id as emp_id, e.designation, e.aadhar_number, 
        e.pan_number, e.bank_account_number, e.bank_ifsc_code, e.bank_name,
        c.name as client_name
       FROM payroll p
       JOIN employees e ON p.employee_id = e.id
       LEFT JOIN clients c ON e.assigned_client_id = c.id
       WHERE p.id = ?`,
      [req.params.id]
    );

    if (result.rows.length === 0) {
      return res.status(404).json({ success: false, message: 'Payroll record not found' });
    }

    const payroll = result.rows[0];
    const canReveal = req.query.reveal === 'true' && (req.user.role === 'admin' || req.user.role === 'accountant');
    if (canReveal) {
      logger.warn(`AUDIT: User ${req.user.userId} (${req.user.role}) revealed PII on payslip PDF for payroll #${payroll.id}.`);
      await logAudit(req, 'payroll', payroll.id, 'view', `Revealed employee PII on payslip PDF #${payroll.id}`);
    }
    const projected = projectEmployeePii(payroll, { reveal: canReveal });
    const employee = {
      full_name: projected.full_name,
      employee_id: projected.emp_id,
      designation: projected.designation,
      aadhar_number: projected.aadhar_number,
      pan_number: projected.pan_number,
      bank_account_number: projected.bank_account_number,
      bank_ifsc_code: projected.bank_ifsc_code,
      bank_name: projected.bank_name
    };
    const client = payroll.client_name ? { name: payroll.client_name } : null;

    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="Payslip-${employee.full_name.replace(/\s+/g, '_')}-${new Date(payroll.payroll_month).toLocaleString('default', { month: 'short', year: 'numeric' })}.pdf"`);

    const agencySetting = await query("SELECT setting_value FROM system_settings WHERE setting_key = 'agency_settings'");
    const agencySettings = agencySetting.rows.length > 0 ? JSON.parse(agencySetting.rows[0].setting_value) : null;

    generatePayslipPDF(payroll, employee, client, agencySettings,
      (chunk) => res.write(chunk),
      () => res.end()
    );
  } catch (error) {
    logError(error, typeof req !== 'undefined' ? req : {}, { feature: 'payroll' });
    logger.error('Generate payslip PDF error:', error);
    if (!res.headersSent) {
      res.status(500).json({ success: false, message: 'Failed to generate Payslip PDF' });
    }
  }
});

module.exports = router;
