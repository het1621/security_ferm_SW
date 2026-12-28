const ExcelJS = require('exceljs');
const { query } = require('../../database/connection');
const { logError } = require('../../utils/errorLogger');
const logger = require('../../utils/logger.js');

async function getClientRevenue(req, res) {
  try {
    const { from_date, to_date, client_id } = req.query;
    let conditions = ["i.status != 'cancelled'"];
    let params = [];
    let pc = 1;

    if (from_date) { conditions.push('i.invoice_date >= ?'); params.push(from_date); }
    if (to_date) { conditions.push('i.invoice_date <= ?'); params.push(to_date); }
    if (client_id) { conditions.push('i.client_id = ?'); params.push(client_id); }

    const where = `WHERE ${conditions.join(' AND ')}`;

    const result = await query(
      `SELECT c.id, c.name as client_name, c.city,
        COUNT(i.id) as invoice_count,
        COALESCE(SUM(i.final_amount), 0) as total_billed,
        COALESCE(SUM(i.payment_received), 0) as total_paid,
        COALESCE(SUM(i.payment_due), 0) as total_due,
        ROUND(CASE WHEN SUM(i.final_amount) > 0 THEN SUM(i.payment_received) * 100.0 / SUM(i.final_amount) ELSE 0 END, 2) as collection_rate
       FROM clients c
       LEFT JOIN invoices i ON c.id = i.client_id ${from_date || to_date || client_id ? `AND ${conditions.filter(c => c !== "i.status != 'cancelled'").join(' AND ')}` : ''} AND i.status != 'cancelled'
       WHERE c.is_active = 1
       GROUP BY c.id, c.name, c.city
       ORDER BY total_billed DESC`,
      params
    );

    res.json({ success: true, data: result.rows });
  } catch (error) {
    logError(error, typeof req !== 'undefined' ? req : {}, { feature: 'reports' });
    logger.error('Client revenue report error:', error);
    res.status(500).json({ success: false, message: 'Failed to generate client revenue report' });
  }
}

async function getMonthlyRevenue(req, res) {
  try {
    const { year = new Date().getFullYear() } = req.query;
    const result = await query(
      `SELECT 
        DATE_FORMAT(invoice_date, '%Y-%m') as month,
        DATE_FORMAT(invoice_date, '%b %Y') as month_label,
        COUNT(*) as invoice_count,
        COALESCE(SUM(final_amount), 0) as total_billed,
        COALESCE(SUM(payment_received), 0) as total_paid,
        COALESCE(SUM(payment_due), 0) as total_due
       FROM invoices
       WHERE YEAR(invoice_date) = ? AND status != 'cancelled'
       GROUP BY DATE_FORMAT(invoice_date, '%Y-%m'), DATE_FORMAT(invoice_date, '%b %Y')
       ORDER BY month ASC`,
      [year]
    );

    res.json({ success: true, data: result.rows });
  } catch (error) {
    logError(error, typeof req !== 'undefined' ? req : {}, { feature: 'reports' });
    res.status(500).json({ success: false, message: 'Failed to generate monthly revenue report' });
  }
}

async function getExpenseSummary(req, res) {
  try {
    const { from_date, to_date } = req.query;
    const year = new Date().getFullYear();

    // Use precise parameterized date range if provided, else fall back to current year
    let categoryParams, categoryWhere;
    if (from_date && to_date) {
      categoryWhere = 'AND expense_date >= DATE(?) AND expense_date <= DATE(?)';
      categoryParams = [from_date, to_date];
    } else if (from_date) {
      categoryWhere = 'AND expense_date >= DATE(?)';
      categoryParams = [from_date];
    } else {
      categoryWhere = 'AND YEAR(expense_date) = ?';
      categoryParams = [year];
    }

    const byCategory = await query(
      `SELECT category, COUNT(*) as count, COALESCE(SUM(amount), 0) as total
       FROM expenses
       WHERE status IN ('approved', 'paid') ${categoryWhere}
       GROUP BY category ORDER BY total DESC`,
      categoryParams
    );

    // Monthly breakdown always shows data for the date range
    let monthlyParams, monthlyWhere;
    if (from_date && to_date) {
      monthlyWhere = 'AND expense_date >= DATE(?) AND expense_date <= DATE(?)';
      monthlyParams = [from_date, to_date];
    } else {
      monthlyWhere = 'AND YEAR(expense_date) = ?';
      monthlyParams = [year];
    }

    const monthly = await query(
      `SELECT DATE_FORMAT(expense_date, '%Y-%m') as month,
        DATE_FORMAT(expense_date, '%b %Y') as month_label,
        COALESCE(SUM(amount), 0) as total
       FROM expenses
       WHERE status IN ('approved', 'paid') ${monthlyWhere}
       GROUP BY DATE_FORMAT(expense_date, '%Y-%m'), DATE_FORMAT(expense_date, '%b %Y')
       ORDER BY month ASC`,
      monthlyParams
    );

    res.json({ success: true, data: { by_category: byCategory.rows, monthly: monthly.rows } });
  } catch (error) {
    logError(error, typeof req !== 'undefined' ? req : {}, { feature: 'reports' });
    res.status(500).json({ success: false, message: 'Failed to generate expense report' });
  }
}

async function getPayrollSummary(req, res) {
  try {
    const { month, year = new Date().getFullYear() } = req.query;

    let whereClause = `WHERE YEAR(payroll_month) = ?`;
    let params = [year];

    if (month) {
      whereClause += ' AND MONTH(payroll_month) = ?';
      params.push(month);
    }

    const result = await query(
      `SELECT 
        DATE_FORMAT(payroll_month, '%Y-%m') as month,
        DATE_FORMAT(payroll_month, '%b %Y') as month_label,
        COUNT(*) as employee_count,
        COALESCE(SUM(gross_salary), 0) as total_gross,
        COALESCE(SUM(pf_deduction), 0) as total_pf,
        COALESCE(SUM(net_salary), 0) as total_net,
        SUM(CASE WHEN payment_status = 'paid' THEN 1 ELSE 0 END) as paid_count,
        SUM(CASE WHEN payment_status = 'pending' THEN 1 ELSE 0 END) as pending_count
       FROM payroll ${whereClause}
       GROUP BY DATE_FORMAT(payroll_month, '%Y-%m'), DATE_FORMAT(payroll_month, '%b %Y')
       ORDER BY month DESC`,
      params
    );

    res.json({ success: true, data: result.rows });
  } catch (error) {
    logError(error, typeof req !== 'undefined' ? req : {}, { feature: 'reports' });
    res.status(500).json({ success: false, message: 'Failed to generate payroll report' });
  }
}

async function getProfitLoss(req, res) {
  try {
    const { from_date, to_date } = req.query;
    const fromDate = from_date || `${new Date().getFullYear()}-01-01`;
    const toDate   = to_date   || new Date().toISOString().split('T')[0];
    
    if (new Date(toDate) < new Date(fromDate)) {
      return res.status(400).json({ success: false, message: 'Invalid date range: to_date must be after from_date' });
    }

    // Revenue: filter by exact invoice date within the range
    const revenue = await query(
      `SELECT COALESCE(SUM(payment_received), 0) as total_revenue,
              COALESCE(SUM(final_amount),     0) as total_billed
       FROM invoices
       WHERE status != 'cancelled'
         AND invoice_date >= date(?)
         AND invoice_date <= date(?)`,
      [fromDate, toDate]
    );

    // Expenses: filter by exact expense date
    const expenses = await query(
      `SELECT COALESCE(SUM(amount), 0) as total_expenses
       FROM expenses
       WHERE status IN ('approved', 'paid')
         AND expense_date >= date(?)
         AND expense_date <= date(?)`,
      [fromDate, toDate]
    );

    // Payroll: any payroll month that overlaps the selected date range
    // payroll_month is stored as the 1st of each month (e.g. 2026-04-01).
    // A month overlaps the range if: month_start <= toDate AND month_end >= fromDate
    const payroll = await query(
      `SELECT COALESCE(SUM(net_salary), 0) as total_payroll
       FROM payroll
       WHERE DATE_FORMAT(payroll_month, '%Y-%m-01') <= DATE(?)
         AND LAST_DAY(payroll_month) >= DATE(?)`,
      [toDate, fromDate]
    );

    const totalRevenue  = parseFloat(revenue.rows[0].total_revenue);
    const totalExpenses = parseFloat(expenses.rows[0].total_expenses);
    const totalPayroll  = parseFloat(payroll.rows[0].total_payroll);
    const totalCosts    = totalExpenses + totalPayroll;
    const profit        = totalRevenue - totalCosts;
    const margin        = totalRevenue > 0 ? (profit / totalRevenue * 100).toFixed(2) : 0;

    // Revenue breakdown by client
    const revenueDetails = await query(
      `SELECT c.name, COALESCE(SUM(i.payment_received), 0) as amount
       FROM invoices i
       JOIN clients c ON i.client_id = c.id
       WHERE i.status != 'cancelled'
         AND i.invoice_date >= date(?)
         AND i.invoice_date <= date(?)
       GROUP BY c.name
       HAVING SUM(i.payment_received) > 0
       ORDER BY amount DESC`,
      [fromDate, toDate]
    );

    // Expense breakdown by category
    const expenseDetails = await query(
      `SELECT category as name, COALESCE(SUM(amount), 0) as amount
       FROM expenses
       WHERE status IN ('approved', 'paid')
         AND expense_date >= date(?)
         AND expense_date <= date(?)
       GROUP BY category
       HAVING SUM(amount) > 0
       ORDER BY amount DESC`,
      [fromDate, toDate]
    );

    // Payroll breakdown by employee (same month-overlap logic)
    const payrollDetails = await query(
      `SELECT e.full_name as name, COALESCE(SUM(p.net_salary), 0) as amount
       FROM payroll p
       JOIN employees e ON p.employee_id = e.id
       WHERE DATE_FORMAT(p.payroll_month, '%Y-%m-01') <= DATE(?)
         AND LAST_DAY(p.payroll_month) >= DATE(?)
       GROUP BY e.full_name
       HAVING SUM(p.net_salary) > 0
       ORDER BY amount DESC`,
      [toDate, fromDate]
    );

    res.json({
      success: true,
      data: {
        period: { from: fromDate, to: toDate },
        revenue: totalRevenue,
        revenue_details: revenueDetails.rows,
        total_billed: parseFloat(revenue.rows[0].total_billed),
        expenses: totalExpenses,
        expense_details: expenseDetails.rows,
        payroll: totalPayroll,
        payroll_details: payrollDetails.rows,
        total_costs: totalCosts,
        profit,
        margin: parseFloat(margin)
      }
    });
  } catch (error) {
    logError(error, typeof req !== 'undefined' ? req : {}, { feature: 'reports' });
    logger.error('Profit-loss error:', error);
    res.status(500).json({ success: false, message: 'Failed to generate P&L report' });
  }
}

async function getOutstandingInvoices(req, res) {
  try {
    const result = await query(
      `SELECT i.*, c.name as client_name, c.phone as client_phone, c.email as client_email,
        c.contact_person,
        DATEDIFF(CURDATE(), i.due_date) as days_overdue
       FROM invoices i
       JOIN clients c ON i.client_id = c.id
       WHERE i.status IN ('sent', 'partially_paid', 'overdue') AND i.payment_due > 0
       ORDER BY i.due_date ASC`
    );

    res.json({ success: true, data: result.rows });
  } catch (error) {
    logError(error, typeof req !== 'undefined' ? req : {}, { feature: 'reports' });
    res.status(500).json({ success: false, message: 'Failed to fetch outstanding invoices' });
  }
}

async function exportReportsExcel(req, res) {
  try {
    const { type, from_date, to_date } = req.query;
    if (!['invoices', 'payroll', 'expenses'].includes(type)) {
      return res.status(400).json({ success: false, message: 'Invalid export type' });
    }

    const fromDate = from_date || `${new Date().getFullYear()}-01-01`;
    const toDate = to_date || new Date().toISOString().split('T')[0];

    const workbook = new ExcelJS.Workbook();
    
    // Sanitize values to prevent CSV/Excel formula injection (Issue #18)
    const sanitizeRow = (row) => {
      const sanitized = {};
      for (const [key, value] of Object.entries(row)) {
        if (typeof value === 'string' && /^[=+\-@\t\r]/.test(value)) {
          sanitized[key] = "'" + value;
        } else {
          sanitized[key] = value;
        }
      }
      return sanitized;
    };

    workbook.creator = 'Security Firm Software';
    workbook.created = new Date();
    
    const sheetName = type.charAt(0).toUpperCase() + type.slice(1);
    const worksheet = workbook.addWorksheet(sheetName);

    if (type === 'invoices') {
      const data = await query(
        `SELECT i.invoice_number, i.invoice_date, i.due_date, c.name as client_name, 
          i.amount_subtotal, i.tax_amount, i.final_amount, i.payment_received, i.status
         FROM invoices i JOIN clients c ON i.client_id = c.id
         WHERE i.invoice_date >= date(?) AND i.invoice_date <= date(?)
         ORDER BY i.invoice_date ASC`,
        [fromDate, toDate]
      );
      worksheet.columns = [
        { header: 'Invoice Number', key: 'invoice_number', width: 20 },
        { header: 'Client', key: 'client_name', width: 30 },
        { header: 'Date', key: 'invoice_date', width: 15 },
        { header: 'Due Date', key: 'due_date', width: 15 },
        { header: 'Subtotal', key: 'amount_subtotal', width: 15 },
        { header: 'Tax', key: 'tax_amount', width: 15 },
        { header: 'Final Amount', key: 'final_amount', width: 15 },
        { header: 'Paid', key: 'payment_received', width: 15 },
        { header: 'Status', key: 'status', width: 15 }
      ];
      data.rows.forEach(r => worksheet.addRow(sanitizeRow(r)));
    } else if (type === 'payroll') {
      const data = await query(
        `SELECT e.employee_id, e.full_name, e.designation, p.payroll_month, 
          p.days_worked, p.gross_salary, p.total_deductions, p.net_salary, p.payment_status
         FROM payroll p JOIN employees e ON p.employee_id = e.id
         WHERE p.payroll_month >= DATE_FORMAT(DATE(?), '%Y-%m-01')
           AND p.payroll_month <= DATE(?)
         ORDER BY p.payroll_month ASC, e.full_name ASC`,
        [fromDate, toDate]
      );
      worksheet.columns = [
        { header: 'Emp ID', key: 'employee_id', width: 15 },
        { header: 'Name', key: 'full_name', width: 30 },
        { header: 'Designation', key: 'designation', width: 25 },
        { header: 'Month', key: 'payroll_month', width: 15 },
        { header: 'Days Worked', key: 'days_worked', width: 15 },
        { header: 'Gross Salary', key: 'gross_salary', width: 15 },
        { header: 'Deductions', key: 'total_deductions', width: 15 },
        { header: 'Net Salary', key: 'net_salary', width: 15 },
        { header: 'Status', key: 'payment_status', width: 15 }
      ];
      data.rows.forEach(r => worksheet.addRow(sanitizeRow(r)));
    } else if (type === 'expenses') {
      const data = await query(
        `SELECT expense_date, category, description, amount, payment_method, status
         FROM expenses
         WHERE expense_date >= date(?) AND expense_date <= date(?)
         ORDER BY expense_date ASC`,
        [fromDate, toDate]
      );
      worksheet.columns = [
        { header: 'Date', key: 'expense_date', width: 15 },
        { header: 'Category', key: 'category', width: 20 },
        { header: 'Description', key: 'description', width: 40 },
        { header: 'Amount', key: 'amount', width: 15 },
        { header: 'Method', key: 'payment_method', width: 15 },
        { header: 'Status', key: 'status', width: 15 }
      ];
      data.rows.forEach(r => worksheet.addRow(sanitizeRow(r)));
    }

    // Styling
    worksheet.getRow(1).font = { bold: true };
    worksheet.getRow(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFEEEEEE' } };

    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="${sheetName}_Export_${fromDate}_to_${toDate}.xlsx"`);
    
    await workbook.xlsx.write(res);
    res.end();
  } catch (error) {
    logError(error, typeof req !== 'undefined' ? req : {}, { feature: 'reports' });
    logger.error('Excel export error:', error);
    if (!res.headersSent) {
      res.status(500).json({ success: false, message: 'Failed to export Excel file' });
    }
  }
}

async function getTdsReport(req, res) {
  try {
    const { from_date, to_date } = req.query;
    let dateFilter = '';
    let params = [];
    if (from_date && to_date) {
      dateFilter = 'WHERE p.payment_date >= ? AND p.payment_date <= ? AND p.tds_deducted > 0';
      params = [from_date, to_date];
    } else {
      dateFilter = 'WHERE p.tds_deducted > 0';
    }

    const result = await query(
      `SELECT 
         c.id as client_id, c.name as client_name, c.gst_number,
         SUM(p.tds_deducted) as total_tds_deducted,
         SUM(p.amount_paid) as total_amount_paid,
         COUNT(p.id) as payment_count
       FROM payments p
       JOIN invoices i ON p.invoice_id = i.id
       JOIN clients c ON i.client_id = c.id
       ${dateFilter}
       GROUP BY c.id, c.name, c.gst_number
       ORDER BY total_tds_deducted DESC`,
      params
    );

    res.json({ success: true, data: result.rows });
  } catch (error) {
    logError(error, typeof req !== 'undefined' ? req : {}, { feature: 'reports' });
    logger.error('TDS report error:', error);
    res.status(500).json({ success: false, message: 'Failed to generate TDS report' });
  }
}

async function getGstBifurcation(req, res) {
  try {
    const { from_date, to_date, type = 'client' } = req.query;
    let dateFilter = '';
    let params = [];
    
    if (type === 'client') {
      if (from_date && to_date) {
        dateFilter = 'AND i.invoice_date >= ? AND i.invoice_date <= ?';
        params = [from_date, to_date];
      }
      const result = await query(
        `SELECT 
           c.id as party_id, c.name as party_name, c.gst_number,
           SUM(i.amount_subtotal) as total_taxable_value,
           SUM(i.cgst_amount) as total_cgst,
           SUM(i.sgst_amount) as total_sgst,
           SUM(i.igst_amount) as total_igst,
           SUM(i.final_amount) as total_invoice_amount,
           COUNT(i.id) as invoice_count
         FROM invoices i
         JOIN clients c ON i.client_id = c.id
         WHERE i.status != 'cancelled' ${dateFilter}
         GROUP BY c.id, c.name, c.gst_number
         ORDER BY total_taxable_value DESC`,
        params
      );
      res.json({ success: true, data: result.rows });
    } else if (type === 'vendor') {
      if (from_date && to_date) {
        dateFilter = 'AND expense_date >= ? AND expense_date <= ?';
        params = [from_date, to_date];
      }
      const result = await query(
        `SELECT 
           vendor_name as party_name, 
           'N/A' as gst_number,
           SUM(amount) as total_taxable_value,
           0 as total_cgst,
           0 as total_sgst,
           0 as total_igst,
           SUM(amount) as total_invoice_amount,
           COUNT(id) as invoice_count
         FROM expenses
         WHERE status IN ('approved', 'paid') AND vendor_name IS NOT NULL AND vendor_name != '' ${dateFilter}
         GROUP BY vendor_name
         ORDER BY total_taxable_value DESC`,
        params
      );
      res.json({ success: true, data: result.rows });
    } else {
      res.status(400).json({ success: false, message: 'Invalid type' });
    }
  } catch (error) {
    logError(error, typeof req !== 'undefined' ? req : {}, { feature: 'reports' });
    logger.error('GST bifurcation report error:', error);
    res.status(500).json({ success: false, message: 'Failed to generate GST bifurcation report' });
  }
}
// DRILL-DOWN ENDPOINTS


async function getDrilldownBilled(req, res) {
  try {
    const { from_date, to_date } = req.query;
    let queryStr = `
      SELECT i.id, i.invoice_number, i.invoice_date, c.name as client_name, i.final_amount, i.status 
      FROM invoices i
      JOIN clients c ON i.client_id = c.id
      WHERE i.status != 'cancelled'
    `;
    const params = [];
    if (from_date) {
      params.push(from_date);
      queryStr += ' AND i.invoice_date >= ?';
    }
    if (to_date) {
      params.push(to_date);
      queryStr += ' AND i.invoice_date <= ?';
    }
    queryStr += ' ORDER BY i.invoice_date DESC';
    const result = await query(queryStr, params);
    res.json({ success: true, data: result.rows });
  } catch (error) {
    logError(error, typeof req !== 'undefined' ? req : {}, { feature: 'reports' });
    res.status(500).json({ success: false, message: 'Failed to fetch billed details' });
  }
}

async function getDrilldownCollected(req, res) {
  try {
    const { from_date, to_date } = req.query;
    let queryStr = `
      SELECT p.id, p.payment_date, i.invoice_number, c.name as client_name, p.amount_paid, p.payment_method
      FROM payments p
      JOIN invoices i ON p.invoice_id = i.id
      JOIN clients c ON i.client_id = c.id
      WHERE 1=1
    `;
    const params = [];
    if (from_date) {
      params.push(from_date);
      queryStr += ' AND p.payment_date >= ?';
    }
    if (to_date) {
      params.push(to_date);
      queryStr += ' AND p.payment_date <= ?';
    }
    queryStr += ' ORDER BY p.payment_date DESC';
    const result = await query(queryStr, params);
    res.json({ success: true, data: result.rows });
  } catch (error) {
    logError(error, typeof req !== 'undefined' ? req : {}, { feature: 'reports' });
    res.status(500).json({ success: false, message: 'Failed to fetch collected details' });
  }
}

async function getDrilldownPending(req, res) {
  try {
    const { from_date, to_date } = req.query;
    let queryStr = `
      SELECT i.id, i.invoice_number, i.invoice_date, i.due_date, c.name as client_name, i.final_amount, i.payment_due
      FROM invoices i
      JOIN clients c ON i.client_id = c.id
      WHERE i.status NOT IN ('paid', 'cancelled') AND i.payment_due > 0
    `;
    const params = [];
    if (from_date) {
      params.push(from_date);
      queryStr += ' AND i.invoice_date >= ?';
    }
    if (to_date) {
      params.push(to_date);
      queryStr += ' AND i.invoice_date <= ?';
    }
    queryStr += ' ORDER BY i.due_date ASC';
    const result = await query(queryStr, params);
    res.json({ success: true, data: result.rows });
  } catch (error) {
    logError(error, typeof req !== 'undefined' ? req : {}, { feature: 'reports' });
    res.status(500).json({ success: false, message: 'Failed to fetch pending details' });
  }
}

async function getDrilldownExpenses(req, res) {
  try {
    const { from_date, to_date, category } = req.query;
    let queryStr = `
      SELECT id, expense_date, category, vendor_name, description, amount, status
      FROM expenses
      WHERE status IN ('approved', 'paid')
    `;
    const params = [];
    if (category) {
      params.push(category);
      queryStr += ' AND category = ?';
    }
    if (from_date) {
      params.push(from_date);
      queryStr += ' AND expense_date >= ?';
    }
    if (to_date) {
      params.push(to_date);
      queryStr += ' AND expense_date <= ?';
    }
    queryStr += ` ORDER BY expense_date DESC`;
    const result = await query(queryStr, params);
    res.json({ success: true, data: result.rows });
  } catch (error) {
    logError(error, typeof req !== 'undefined' ? req : {}, { feature: 'reports' });
    res.status(500).json({ success: false, message: 'Failed to fetch expense details' });
  }
}

async function getDrilldownMonthly(req, res) {
  try {
    const { year, month } = req.query; // month is 1-12
    if (!year || !month) return res.status(400).json({ success: false, message: 'Year and month required' });
    
    const startDate = `${year}-${String(month).padStart(2, '0')}-01`;
    const endDate = new Date(year, month, 0).toISOString().split('T')[0]; // Last day of month

    // Fetch invoices for this month
    const invoices = await query(`
      SELECT i.invoice_number, i.invoice_date, c.name as client_name, i.final_amount, 'Billed' as type
      FROM invoices i
      JOIN clients c ON i.client_id = c.id
      WHERE i.status != 'cancelled' AND i.invoice_date >= ? AND i.invoice_date <= ?
      ORDER BY i.invoice_date DESC
    `, [startDate, endDate]);

    // Fetch payments for this month
    const payments = await query(`
      SELECT p.payment_date, i.invoice_number, c.name as client_name, p.amount_paid as final_amount, 'Collected' as type
      FROM payments p
      JOIN invoices i ON p.invoice_id = i.id
      JOIN clients c ON i.client_id = c.id
      WHERE p.payment_date >= ? AND p.payment_date <= ?
      ORDER BY p.payment_date DESC
    `, [startDate, endDate]);

    res.json({ 
      success: true, 
      data: {
        billed: invoices.rows,
        collected: payments.rows
      }
    });
  } catch (error) {
    logError(error, typeof req !== 'undefined' ? req : {}, { feature: 'reports' });
    res.status(500).json({ success: false, message: 'Failed to fetch monthly details' });
  }
}

async function getDrilldownRevenue(req, res) {
  try {
    const { from_date, to_date, client_name } = req.query;
    let queryStr = `
      SELECT i.invoice_number, i.invoice_date, c.name as client_name, i.final_amount, i.payment_received
      FROM invoices i
      JOIN clients c ON i.client_id = c.id
      WHERE i.status != 'cancelled' AND i.payment_received > 0
    `;
    const params = [];
    if (from_date) {
      params.push(from_date);
      queryStr += ' AND i.invoice_date >= ?';
    }
    if (to_date) {
      params.push(to_date);
      queryStr += ' AND i.invoice_date <= ?';
    }
    if (client_name) {
      params.push(client_name);
      queryStr += ' AND c.name = ?';
    }
    queryStr += ` ORDER BY i.invoice_date DESC`;
    
    const result = await query(queryStr, params);
    res.json({ success: true, data: result.rows });
  } catch (error) {
    logError(error, typeof req !== 'undefined' ? req : {}, { feature: 'reports' });
    res.status(500).json({ success: false, message: 'Failed to fetch revenue drilldown details' });
  }
}

module.exports = {
  getClientRevenue,
  getMonthlyRevenue,
  getExpenseSummary,
  getPayrollSummary,
  getProfitLoss,
  getOutstandingInvoices,
  exportReportsExcel,
  getTdsReport,
  getGstBifurcation,
  getDrilldownBilled,
  getDrilldownCollected,
  getDrilldownPending,
  getDrilldownExpenses,
  getDrilldownMonthly,
  getDrilldownRevenue,
};
