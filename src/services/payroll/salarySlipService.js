/**
 * src/services/payroll/salarySlipService.js
 * 
 * Service for generating salary slips from salary structures.
 * Handles generation, batch processing, approval workflow,
 * and component-level breakdowns.
 */

const { query, withTransaction } = require('../../database/connection');
const {
  calculatePayrollForEmployee,
  getAttendanceDaysWorked,
  parsePayrollMonth,
} = require('./payrollCalculator');
const { projectEmployeePii } = require('../../utils/fieldEncryption');
const logger = require('../../utils/logger');

class SalarySlipService {

  /**
   * Generate a salary slip using the single canonical payroll calculator.
   */
  async generate(employeeId, payrollMonth, daysWorked, userId) {
    const period = parsePayrollMonth(payrollMonth);

    const existing = await query(
      'SELECT id FROM salary_slips WHERE employee_id = ? AND payroll_month = ?',
      [employeeId, period.ym]
    );
    if (existing.rows.length > 0) {
      throw new Error(`Salary slip already exists for employee #${employeeId} for ${period.ym}`);
    }

    const { employee: emp, breakdown } = await calculatePayrollForEmployee(employeeId, period.ym, daysWorked);

    const slipId = await withTransaction(async (tx) => {
      const slipResult = await tx.query(
        `INSERT INTO salary_slips
          (employee_id, payroll_month, salary_structure_id, days_in_month, days_worked, days_absent,
           total_earnings, total_deductions, net_salary, status, created_by)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'draft', ?)`,
        [
          employeeId, period.ym, emp.struct_id, breakdown.days_in_month,
          breakdown.days_worked, breakdown.days_absent,
          breakdown.gross_salary, breakdown.total_deductions, breakdown.net_salary,
          userId,
        ]
      );
      const newSlipId = slipResult.insertId;

      for (const e of breakdown.earnings) {
        await tx.query(
          `INSERT INTO salary_slip_components (salary_slip_id, component_code, component_name, type, amount, display_order)
           VALUES (?, ?, ?, 'earning', ?, ?)`,
          [newSlipId, e.code, e.name, e.amount, e.order]
        );
      }
      for (const d of breakdown.deductions) {
        await tx.query(
          `INSERT INTO salary_slip_components (salary_slip_id, component_code, component_name, type, amount, display_order)
           VALUES (?, ?, ?, 'deduction', ?, ?)`,
          [newSlipId, d.code, d.name, d.amount, d.order]
        );
      }
      return newSlipId;
    });

    return this.findById(slipId);
  }

  /**
   * Batch generate salary slips for all active employees using attendance-fed days.
   */
  async batchGenerate(payrollMonth, userId) {
    const period = parsePayrollMonth(payrollMonth);
    const employees = await query(
      `SELECT e.id, e.full_name, e.salary_structure_id
       FROM employees e
       WHERE e.is_active = 1 AND e.salary_structure_id IS NOT NULL`
    );

    let generated = 0, skipped = 0, errors = 0;
    const results = [];

    for (const emp of employees.rows) {
      try {
        const existing = await query(
          'SELECT id FROM salary_slips WHERE employee_id = ? AND payroll_month = ?',
          [emp.id, period.ym]
        );
        if (existing.rows.length > 0) { skipped++; continue; }

        const attendanceDays = await getAttendanceDaysWorked(emp.id, period.ym);
        const daysWorked = attendanceDays !== null ? attendanceDays : period.daysInMonth;

        const slip = await this.generate(emp.id, period.ym, daysWorked, userId);
        results.push({ employee: emp.full_name, status: 'generated', slip_id: slip.id });
        generated++;
      } catch (err) {
        results.push({ employee: emp.full_name, status: 'error', error: err.message });
        errors++;
      }
    }

    return { generated, skipped, errors, total: employees.rows.length, details: results };
  }

  /**
   * Find a salary slip by ID with components.
   * Employee PII is masked by default so encrypted ciphertext never leaks.
   */
  async findById(id, { revealPii = false } = {}) {
    const result = await query(
      `SELECT ss.*, e.full_name as employee_name, e.employee_id as emp_code,
              e.designation, e.bank_account_number, e.bank_ifsc_code, e.bank_name,
              e.pan_number, e.aadhar_number,
              st.name as structure_name,
              u.full_name as approved_by_name
       FROM salary_slips ss
       JOIN employees e ON ss.employee_id = e.id
       LEFT JOIN salary_structures st ON ss.salary_structure_id = st.id
       LEFT JOIN users u ON ss.approved_by = u.id
       WHERE ss.id = ?`,
      [id]
    );
    if (result.rows.length === 0) return null;

    const slip = projectEmployeePii(result.rows[0], { reveal: revealPii });

    // Fetch components
    const comps = await query(
      `SELECT * FROM salary_slip_components WHERE salary_slip_id = ? ORDER BY display_order`,
      [id]
    );
    slip.earnings = comps.rows.filter(c => c.type === 'earning');
    slip.deductions = comps.rows.filter(c => c.type === 'deduction');

    return slip;
  }

  /**
   * List salary slips with filters.
   */
  async findAll(filters = {}) {
    const { employee_id, payroll_month, status, page = 1, limit = 50 } = filters;

    const conditions = [];
    const params = [];

    if (employee_id) { conditions.push('ss.employee_id = ?'); params.push(employee_id); }
    if (payroll_month) { conditions.push('ss.payroll_month = ?'); params.push(payroll_month); }
    if (status) { conditions.push('ss.status = ?'); params.push(status); }

    const where = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
    const offset = (parseInt(page, 10) - 1) * parseInt(limit, 10);

    const result = await query(
      `SELECT ss.*, e.full_name as employee_name, e.employee_id as emp_code, e.designation,
              st.name as structure_name
       FROM salary_slips ss
       JOIN employees e ON ss.employee_id = e.id
       LEFT JOIN salary_structures st ON ss.salary_structure_id = st.id
       ${where}
       ORDER BY ss.payroll_month DESC, e.full_name ASC
       LIMIT ? OFFSET ?`,
      [...params, parseInt(limit, 10), offset]
    );

    const countResult = await query(
      `SELECT COUNT(*) as count FROM salary_slips ss ${where}`,
      params
    );

    // Summary totals for the filtered set
    const totalsResult = await query(
      `SELECT 
         SUM(total_earnings) as sum_earnings,
         SUM(total_deductions) as sum_deductions,
         SUM(net_salary) as sum_net,
         COUNT(CASE WHEN status = 'draft' THEN 1 END) as draft_count,
         COUNT(CASE WHEN status = 'pending' THEN 1 END) as pending_count,
         COUNT(CASE WHEN status = 'approved' THEN 1 END) as approved_count,
         COUNT(CASE WHEN status = 'paid' THEN 1 END) as paid_count
       FROM salary_slips ss ${where}`,
      params
    );

    return {
      data: result.rows,
      summary: totalsResult.rows[0],
      pagination: {
        total: parseInt(countResult.rows[0].count),
        page: parseInt(page),
        limit: parseInt(limit),
      },
    };
  }

  // Approval Workflow

  /**
   * Submit slip for approval (draft → pending).
   */
  async submitForApproval(id) {
    return this._transition(id, 'draft', 'pending');
  }

  /**
   * Approve a salary slip (pending → approved) atomically.
   */
  async approve(id, userId) {
    const result = await query(
      `UPDATE salary_slips SET status = 'approved', approved_by = ?, approved_at = CURRENT_TIMESTAMP, updated_at = CURRENT_TIMESTAMP
       WHERE id = ? AND status = 'pending'`,
      [userId, id]
    );
    if (result.rowCount === 0) {
      const slip = await this.findById(id);
      if (!slip) throw new Error('Salary slip not found');
      throw new Error('Only pending slips can be approved');
    }
    return this.findById(id);
  }

  /**
   * Bulk approve all pending slips for a month.
   */
  async bulkApprove(payrollMonth, userId) {
    const result = await query(
      `UPDATE salary_slips SET status = 'approved', approved_by = ?, approved_at = CURRENT_TIMESTAMP, updated_at = CURRENT_TIMESTAMP
       WHERE payroll_month = ? AND status = 'pending'`,
      [userId, payrollMonth]
    );
    return { approved: result.rowCount, payroll_month: payrollMonth };
  }

  /**
   * Mark as paid (approved → paid) atomically.
   */
  async markPaid(id, paymentDetails = {}) {
    const result = await query(
      `UPDATE salary_slips SET status = 'paid', paid_at = CURRENT_TIMESTAMP,
       payment_method = ?, transaction_reference = ?, updated_at = CURRENT_TIMESTAMP
       WHERE id = ? AND status = 'approved'`,
      [paymentDetails.payment_method || 'bank_transfer', paymentDetails.transaction_reference || null, id]
    );
    if (result.rowCount === 0) {
      const slip = await this.findById(id);
      if (!slip) throw new Error('Salary slip not found');
      throw new Error('Only approved slips can be marked as paid');
    }
    return this.findById(id);
  }

  /**
   * Cancel a slip (any status except paid → cancelled) atomically.
   */
  async cancel(id) {
    const result = await query(
      `UPDATE salary_slips SET status = 'cancelled', updated_at = CURRENT_TIMESTAMP
       WHERE id = ? AND status <> 'paid'`,
      [id]
    );
    if (result.rowCount === 0) {
      const slip = await this.findById(id);
      if (!slip) throw new Error('Salary slip not found');
      throw new Error('Cannot cancel a paid salary slip');
    }
    return this.findById(id);
  }

  // Private Helpers

  async _transition(id, fromStatus, toStatus) {
    const result = await query(
      `UPDATE salary_slips SET status = ?, updated_at = CURRENT_TIMESTAMP
       WHERE id = ? AND status = ?`,
      [toStatus, id, fromStatus]
    );
    if (result.rowCount === 0) {
      const slip = await this.findById(id);
      if (!slip) throw new Error('Salary slip not found');
      throw new Error(`Slip must be "${fromStatus}" to transition to "${toStatus}"`);
    }
    return this.findById(id);
  }
}

module.exports = new SalarySlipService();
