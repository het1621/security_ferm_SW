const { query } = require('../../database/connection');
const { logError } = require('../../utils/errorLogger');
const logger = require('../../utils/logger.js');

async function getAdvancedMetrics(req, res) {
  try {
    const { from_date, to_date } = req.query;
    const fromDate = from_date || `${new Date().getFullYear()}-01-01`;
    const toDate   = to_date   || new Date().toISOString().split('T')[0];

    if (new Date(toDate) < new Date(fromDate)) {
      return res.status(400).json({ success: false, message: 'Invalid date range: to_date must be after from_date' });
    }

    // Days in the selected period
    const msPerDay = 1000 * 60 * 60 * 24;
    const daysInPeriod = Math.max(1, Math.round(
      (new Date(toDate) - new Date(fromDate)) / msPerDay
    ) + 1);

    // DSO: (Total Outstanding Receivables / Total Billed) × Days in Period
    const dsoData = await query(
      `SELECT
         COALESCE(SUM(payment_due), 0)   AS total_due,
         COALESCE(SUM(final_amount), 0)  AS total_billed
       FROM invoices
       WHERE status != 'cancelled'
         AND invoice_date >= date(?)
         AND invoice_date <= date(?)`,
      [fromDate, toDate]
    );
    const totalDue    = parseFloat(dsoData.rows[0].total_due);
    const totalBilled = parseFloat(dsoData.rows[0].total_billed);
    const dso = totalBilled > 0
      ? parseFloat(((totalDue / totalBilled) * daysInPeriod).toFixed(1))
      : 0;

    // Client Profitability: per-client revenue vs guard payroll cost
    const clientProfit = await query(
      `SELECT
         c.id,
         c.name AS client_name,
         c.monthly_rate,
         COALESCE(inv.total_billed, 0)    AS total_billed,
         COALESCE(inv.total_collected, 0) AS total_collected,
         COALESCE(pay.guard_cost, 0)      AS guard_cost,
         COUNT(e.id)                       AS guard_count
       FROM clients c
       LEFT JOIN (
         SELECT client_id,
                COALESCE(SUM(final_amount), 0)     AS total_billed,
                COALESCE(SUM(payment_received), 0) AS total_collected
         FROM invoices
         WHERE status != 'cancelled'
           AND invoice_date >= DATE(?)
           AND invoice_date <= DATE(?)
         GROUP BY client_id
       ) inv ON c.id = inv.client_id
       LEFT JOIN employees e ON e.assigned_client_id = c.id AND e.is_active = 1
       LEFT JOIN (
         SELECT emp.assigned_client_id,
                COALESCE(SUM(p.net_salary), 0) AS guard_cost
         FROM payroll p
         JOIN employees emp ON p.employee_id = emp.id
         WHERE DATE_FORMAT(p.payroll_month, '%Y-%m-01') <= DATE(?)
           AND LAST_DAY(p.payroll_month) >= DATE(?)
         GROUP BY emp.assigned_client_id
       ) pay ON c.id = pay.assigned_client_id
       WHERE c.is_active = 1
       GROUP BY c.id, c.name, c.monthly_rate, inv.total_billed, inv.total_collected, pay.guard_cost
       ORDER BY total_collected DESC`,
      [fromDate, toDate, toDate, fromDate]
    );

    const clientData = clientProfit.rows.map(r => {
      const revenue   = parseFloat(r.total_collected);
      const cost      = parseFloat(r.guard_cost);
      const profit    = revenue - cost;
      const margin    = revenue > 0 ? parseFloat((profit / revenue * 100).toFixed(1)) : 0;
      return {
        client_name:     r.client_name,
        total_billed:    parseFloat(r.total_billed),
        total_collected: revenue,
        guard_cost:      cost,
        guard_count:     parseInt(r.guard_count),
        profit,
        margin
      };
    });

    res.json({
      success: true,
      data: {
        dso,
        days_in_period: daysInPeriod,
        total_due:    totalDue,
        total_billed: totalBilled,
        client_profitability: clientData
      }
    });
  } catch (error) {
    logError(error, typeof req !== 'undefined' ? req : {}, { feature: 'reports' });
    logger.error('Advanced metrics error:', error);
    res.status(500).json({ success: false, message: 'Failed to compute advanced metrics' });
  }
}

async function getAlerts(req, res) {
  try {
    const alerts = [];

    // 1. Contracts expiring within 60 days
    const expiring = await query(
      `SELECT id, name, contract_end_date,
              DATEDIFF(contract_end_date, CURDATE()) AS days_left,
              monthly_rate
       FROM clients
       WHERE is_active = 1
         AND contract_end_date IS NOT NULL
         AND contract_end_date >= CURDATE()
         AND contract_end_date <= DATE_ADD(CURDATE(), INTERVAL 60 DAY)
       ORDER BY days_left ASC`
    );
    expiring.rows.forEach(r => {
      const days = parseInt(r.days_left);
      alerts.push({
        type: 'contract_expiring',
        severity: days <= 14 ? 'critical' : days <= 30 ? 'high' : 'medium',
        title: `Contract Expiring — ${r.name}`,
        message: `Contract expires in ${days} day${days === 1 ? '' : 's'} on ${r.contract_end_date?.toISOString?.()?.split('T')[0] || r.contract_end_date}`,
        meta: { client_id: r.id, monthly_rate: r.monthly_rate },
        action: { label: 'View Client', path: '/clients' }
      });
    });

    // 2. Overdue invoices (status = overdue OR due_date passed)
    const overdue = await query(
      `SELECT i.id, i.invoice_number, i.payment_due, i.due_date,
              c.name AS client_name,
              DATEDIFF(CURDATE(), i.due_date) AS days_overdue
       FROM invoices i
       JOIN clients c ON i.client_id = c.id
       WHERE i.payment_due > 0
         AND i.status NOT IN ('paid','cancelled')
         AND i.due_date < CURDATE()
       ORDER BY i.due_date ASC
       LIMIT 5`
    );
    overdue.rows.forEach(r => {
      const days = parseInt(r.days_overdue);
      alerts.push({
        type: 'invoice_overdue',
        severity: days > 60 ? 'critical' : days > 30 ? 'high' : 'medium',
        title: `Overdue Invoice — ${r.client_name}`,
        message: `${r.invoice_number}: ₹${parseFloat(r.payment_due).toLocaleString('en-IN')} overdue by ${days} day${days === 1 ? '' : 's'}`,
        meta: { invoice_id: r.id, amount: r.payment_due },
        action: { label: 'View Invoice', path: '/invoices' }
      });
    });

    // 3. Payroll pending for current month
    const payrollPending = await query(
      `SELECT COUNT(*) AS pending_count, COALESCE(SUM(net_salary),0) AS pending_amount
       FROM payroll
       WHERE payment_status = 'pending'
         AND payroll_month >= DATE_FORMAT(CURDATE(), '%Y-%m-01')`
    );
    if (parseInt(payrollPending.rows[0].pending_count) > 0) {
      alerts.push({
        type: 'payroll_pending',
        severity: 'high',
        title: 'Payroll Pending',
        message: `${payrollPending.rows[0].pending_count} employees not paid this month — ₹${parseFloat(payrollPending.rows[0].pending_amount).toLocaleString('en-IN')} outstanding`,
        action: { label: 'Process Payroll', path: '/payroll' }
      });
    }

    // 4. High labour ratio warning (last 30 days)
    const labourCheck = await query(
      `SELECT
         COALESCE(SUM(p.net_salary), 0) AS payroll,
         COALESCE((SELECT SUM(payment_received) FROM invoices
                   WHERE invoice_date >= DATE_SUB(CURDATE(), INTERVAL 30 DAY)), 0) AS revenue
       FROM payroll p
       WHERE p.payroll_month >= DATE_SUB(DATE_FORMAT(CURDATE(), '%Y-%m-01'), INTERVAL 30 DAY)
         AND p.payroll_month <= DATE_FORMAT(CURDATE(), '%Y-%m-01')`
    );
    const lPayroll = parseFloat(labourCheck.rows[0].payroll);
    const lRevenue = parseFloat(labourCheck.rows[0].revenue);
    const lRatio = lRevenue > 0 ? (lPayroll / lRevenue * 100) : 0;
    if (lRatio > 75) {
      alerts.push({
        type: 'high_labour_ratio',
        severity: 'high',
        title: 'Labour Cost Too High',
        message: `Payroll is ${lRatio.toFixed(1)}% of recent revenue (target: < 65%). Profitability at risk.`,
        action: { label: 'View Reports', path: '/reports' }
      });
    }

    // 5. Collection rate below 70% (last 60 days)
    const collectionCheck = await query(
      `SELECT
         COALESCE(SUM(final_amount), 0) AS billed,
         COALESCE(SUM(payment_received), 0) AS collected
       FROM invoices
       WHERE status != 'cancelled'
         AND invoice_date >= DATE_SUB(CURDATE(), INTERVAL 60 DAY)`
    );
    const cBilled    = parseFloat(collectionCheck.rows[0].billed);
    const cCollected = parseFloat(collectionCheck.rows[0].collected);
    const cRate      = cBilled > 0 ? (cCollected / cBilled * 100) : 100;
    if (cBilled > 0 && cRate < 70) {
      alerts.push({
        type: 'low_collection',
        severity: 'medium',
        title: 'Low Collection Rate',
        message: `Only ${cRate.toFixed(1)}% collected in the last 60 days. ₹${(cBilled - cCollected).toLocaleString('en-IN')} still outstanding.`,
        action: { label: 'View Invoices', path: '/invoices' }
      });
    }

    // Sort by severity
    const order = { critical: 0, high: 1, medium: 2, low: 3 };
    alerts.sort((a, b) => order[a.severity] - order[b.severity]);

    res.json({ success: true, alerts, count: alerts.length });
  } catch (error) {
    logError(error, typeof req !== 'undefined' ? req : {}, { feature: 'reports' });
    logger.error('Alerts error:', error);
    res.status(500).json({ success: false, message: 'Failed to fetch alerts' });
  }
}

async function getMonthlyTrend(req, res) {
  try {
    const { from_date, to_date, year } = req.query;

    // Build date boundaries
    const fromDate = from_date || `${year || new Date().getFullYear()}-01-01`;
    const toDate   = to_date   || new Date().toISOString().split('T')[0];

    // Monthly revenue actuals within the date range
    const trend = await query(
      `SELECT
         DATE_FORMAT(invoice_date, '%Y-%m') AS ym,
         COALESCE(SUM(payment_received), 0) AS collected,
         COALESCE(SUM(final_amount), 0) AS billed
       FROM invoices
       WHERE status != 'cancelled'
         AND invoice_date >= ?
         AND invoice_date <= ?
       GROUP BY ym
       ORDER BY ym`,
      [fromDate, toDate]
    );

    // Monthly payroll costs within range (MySQL-compatible)
    const costs = await query(
      `SELECT
         DATE_FORMAT(payroll_month, '%Y-%m') AS ym,
         COALESCE(SUM(net_salary), 0) AS payroll_cost
       FROM payroll
       WHERE DATE_FORMAT(payroll_month, '%Y-%m') >= DATE_FORMAT(?, '%Y-%m')
         AND DATE_FORMAT(payroll_month, '%Y-%m') <= DATE_FORMAT(?, '%Y-%m')
       GROUP BY ym`,
      [fromDate, toDate]
    );
    const costMap = {};
    costs.rows.forEach(r => { costMap[r.ym] = parseFloat(r.payroll_cost); });

    const expCosts = await query(
      `SELECT
         DATE_FORMAT(expense_date, '%Y-%m') AS ym,
         COALESCE(SUM(amount), 0) AS exp_cost
       FROM expenses
       WHERE status IN ('approved', 'paid')
         AND expense_date >= ?
         AND expense_date <= ?
       GROUP BY ym`,
      [fromDate, toDate]
    );
    expCosts.rows.forEach(r => {
      costMap[r.ym] = (costMap[r.ym] || 0) + parseFloat(r.exp_cost);
    });

    // Build a rolling month list from fromDate to toDate
    const monthlyData = [];
    const start = new Date(fromDate + 'T00:00:00');
    const end   = new Date(toDate   + 'T00:00:00');
    const now   = new Date();
    let cur = new Date(start.getFullYear(), start.getMonth(), 1);
    const monthLabels = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];

    while (cur <= end) {
      const ym  = `${cur.getFullYear()}-${String(cur.getMonth()+1).padStart(2,'0')}`;
      const row = trend.rows.find(r => r.ym === ym);
      const isFuture = cur > now;
      monthlyData.push({
        month:     `${monthLabels[cur.getMonth()]} ${cur.getFullYear()}`,
        month_num: cur.getMonth() + 1,
        ym,
        collected: row ? parseFloat(row.collected) : 0,
        billed:    row ? parseFloat(row.billed)    : 0,
        costs:     costMap[ym] || 0,
        is_future: isFuture
      });
      cur.setMonth(cur.getMonth() + 1);
    }

    // Forecast from actual months
    const actualMonths = monthlyData.filter(m => !m.is_future && m.collected > 0);
    const runRate = actualMonths.length > 0
      ? actualMonths.reduce((s, m) => s + m.collected, 0) / actualMonths.length : 0;
    const ytdCollected = actualMonths.reduce((s, m) => s + m.collected, 0);
    const remainingMonths = Math.max(0, 12 - (now.getMonth() + 1));
    const forecast = ytdCollected + (runRate * remainingMonths);

    // MoM growth
    for (let i = 1; i < monthlyData.length; i++) {
      const prev = monthlyData[i-1].collected;
      const curr = monthlyData[i].collected;
      monthlyData[i].mom_pct = prev > 0 && curr > 0
        ? parseFloat(((curr - prev) / prev * 100).toFixed(1)) : null;
    }
    if (monthlyData.length > 0) monthlyData[0].mom_pct = null;

    res.json({
      success: true,
      monthly: monthlyData,
      run_rate: parseFloat(runRate.toFixed(0)),
      ytd_collected: ytdCollected,
      year_end_forecast: parseFloat(forecast.toFixed(0)),
      months_elapsed: actualMonths.length
    });
  } catch (error) {
    logError(error, typeof req !== 'undefined' ? req : {}, { feature: 'reports' });
    logger.error('Monthly trend error:', error);
    res.status(500).json({ success: false, message: 'Failed to generate monthly trend' });
  }
}

async function getReceivablesAging(req, res) {
  try {
    const result = await query(
      `SELECT
         i.id, i.invoice_number, i.due_date,
         i.payment_due, i.payment_received, i.final_amount, i.status,
         c.name AS client_name, c.phone AS client_phone,
         DATEDIFF(CURDATE(), i.due_date) AS days_overdue,
         CASE
           WHEN DATEDIFF(CURDATE(), i.due_date) <= 0  THEN 'current'
           WHEN DATEDIFF(CURDATE(), i.due_date) <= 30 THEN '1_30'
           WHEN DATEDIFF(CURDATE(), i.due_date) <= 60 THEN '31_60'
           WHEN DATEDIFF(CURDATE(), i.due_date) <= 90 THEN '61_90'
           ELSE '90_plus'
         END AS bucket
       FROM invoices i
       JOIN clients c ON i.client_id = c.id
       WHERE i.payment_due > 0
         AND i.status NOT IN ('paid', 'cancelled')
       ORDER BY i.due_date ASC`
    );

    const rows = result.rows;
    const buckets = {
      current: { label: 'Current (Not Yet Due)', amount: 0, count: 0, invoices: [] },
      '1_30':   { label: '1–30 Days Overdue',   amount: 0, count: 0, invoices: [] },
      '31_60':  { label: '31–60 Days Overdue',  amount: 0, count: 0, invoices: [] },
      '61_90':  { label: '61–90 Days Overdue',  amount: 0, count: 0, invoices: [] },
      '90_plus':{ label: '90+ Days (Bad Debt Risk)', amount: 0, count: 0, invoices: [] }
    };

    rows.forEach(r => {
      const b = r.bucket;
      const amt = parseFloat(r.payment_due);
      buckets[b].amount += amt;
      buckets[b].count  += 1;
      buckets[b].invoices.push({
        id: r.id,
        invoice_number: r.invoice_number,
        client_name: r.client_name,
        due_date: r.due_date,
        days_overdue: parseInt(r.days_overdue),
        payment_due: amt,
        status: r.status
      });
    });

    const totalOutstanding = Object.values(buckets).reduce((s, b) => s + b.amount, 0);

    res.json({ success: true, buckets, total_outstanding: totalOutstanding });
  } catch (error) {
    logError(error, typeof req !== 'undefined' ? req : {}, { feature: 'reports' });
    logger.error('Receivables aging error:', error);
    res.status(500).json({ success: false, message: 'Failed to fetch receivables aging' });
  }
}

// PATCH /api/clients/:id/renew — Contract Renewal

// GET /api/reports/business-analytics — Medium-tier analytics bundle
// Computes: attendance rate, rev/employee, concentration risk, burn rate,

async function getBusinessAnalytics(req, res) {
  try {
    const { from_date, to_date } = req.query;
    const fromDate = from_date || `${new Date().getFullYear()}-01-01`;
    const toDate   = to_date   || new Date().toISOString().split('T')[0];

    // 1. Attendance Rate & Absenteeism Cost
    const attendance = await query(
      `SELECT
         COUNT(*) AS total_records,
         SUM(CASE WHEN status = 'present' THEN 1 ELSE 0 END) AS present,
         SUM(CASE WHEN status = 'absent' THEN 1 ELSE 0 END)  AS absent,
         SUM(CASE WHEN status = 'leave' THEN 1 ELSE 0 END)   AS on_leave,
         SUM(CASE WHEN status = 'half_day' THEN 1 ELSE 0 END) AS half_day,
         SUM(CASE WHEN status = 'holiday' THEN 1 ELSE 0 END)  AS holidays
       FROM attendance
       WHERE attendance_date >= date(?) AND attendance_date <= date(?)`,
      [fromDate, toDate]
    );
    const att = attendance.rows[0];
    const totalWorking = parseInt(att.total_records) - parseInt(att.holidays);
    const presentDays  = parseInt(att.present) + parseInt(att.half_day) * 0.5;
    const attendanceRate = totalWorking > 0 ? parseFloat((presentDays / totalWorking * 100).toFixed(1)) : 0;

    // Per-client attendance
    const clientAttendance = await query(
      `SELECT c.name AS client_name,
         COUNT(*) AS total,
         SUM(CASE WHEN a.status = 'present' THEN 1 ELSE 0 END) AS present,
         SUM(CASE WHEN a.status = 'absent' THEN 1 ELSE 0 END)  AS absent
       FROM attendance a
       JOIN clients c ON a.client_id = c.id
       WHERE a.attendance_date >= date(?) AND a.attendance_date <= date(?)
       GROUP BY c.name
       ORDER BY present DESC`,
      [fromDate, toDate]
    );

    const absentCost = await query(
      `SELECT COALESCE(SUM(p.base_salary / 30.0 * p.days_absent), 0) AS cost
       FROM payroll p
       WHERE p.payroll_month >= DATE_FORMAT(DATE(?), '%Y-%m-01')
         AND p.payroll_month <= DATE(?)`,
      [fromDate, toDate]
    );

    const revenuePerEmp = await query(
      `SELECT
         COALESCE(SUM(i.payment_received), 0) AS total_revenue,
         (SELECT COUNT(*) FROM employees WHERE is_active = 1) AS active_employees,
         (SELECT COALESCE(AVG(net_salary), 0) FROM payroll
          WHERE payroll_month >= DATE_FORMAT(DATE(?), '%Y-%m-01') AND payroll_month <= DATE(?)) AS avg_salary
       FROM invoices i
       WHERE i.status != 'cancelled'
         AND i.invoice_date >= DATE(?) AND i.invoice_date <= DATE(?)`,
      [fromDate, toDate, fromDate, toDate]
    );
    const rpe = revenuePerEmp.rows[0];
    const empCount = parseInt(rpe.active_employees) || 1;
    const totalRev = parseFloat(rpe.total_revenue);
    // Months in range for per-month calculation
    const monthsInRange = Math.max(1, Math.ceil(
      (new Date(toDate) - new Date(fromDate)) / (1000 * 60 * 60 * 24 * 30)
    ));
    const revPerEmpPerMonth = parseFloat((totalRev / empCount / monthsInRange).toFixed(0));

    // 3. Client Concentration Risk
    const concentration = await query(
      `SELECT c.name AS client_name,
         COALESCE(SUM(i.payment_received), 0) AS revenue
       FROM invoices i
       JOIN clients c ON i.client_id = c.id
       WHERE i.status != 'cancelled'
         AND i.invoice_date >= date(?) AND i.invoice_date <= date(?)
       GROUP BY c.name
       ORDER BY revenue DESC`,
      [fromDate, toDate]
    );
    const totalConcentrationRev = concentration.rows.reduce((s, r) => s + parseFloat(r.revenue), 0);
    const concentrationData = concentration.rows.map(r => ({
      client: r.client_name,
      revenue: parseFloat(r.revenue),
      pct: totalConcentrationRev > 0 ? parseFloat((parseFloat(r.revenue) / totalConcentrationRev * 100).toFixed(1)) : 0
    }));
    const topClientPct = concentrationData.length > 0 ? concentrationData[0].pct : 0;
    const top3Pct = concentrationData.slice(0, 3).reduce((s, c) => s + c.pct, 0);
    const concentrationRisk = topClientPct > 40 ? 'critical' : topClientPct > 30 ? 'high' : 'healthy';

    // 4. Burn Rate & Runway
    const burnData = await query(
      `SELECT
         COALESCE((SELECT SUM(net_salary) FROM payroll
                   WHERE payroll_month >= DATE_FORMAT(DATE(?), '%Y-%m-01') AND payroll_month <= DATE(?)), 0) AS payroll_cost,
         COALESCE((SELECT SUM(amount) FROM expenses
                   WHERE status IN ('approved','paid') AND expense_date >= DATE(?) AND expense_date <= DATE(?)), 0) AS expense_cost,
         COALESCE((SELECT SUM(payment_received) FROM invoices
                   WHERE status != 'cancelled' AND invoice_date >= DATE(?) AND invoice_date <= DATE(?)), 0) AS cash_in
       `,
      [fromDate, toDate, fromDate, toDate, fromDate, toDate]
    );
    const bd = burnData.rows[0];
    const totalCosts  = parseFloat(bd.payroll_cost) + parseFloat(bd.expense_cost);
    const monthlyBurn = parseFloat((totalCosts / monthsInRange).toFixed(0));
    const monthlyCashIn = parseFloat((parseFloat(bd.cash_in) / monthsInRange).toFixed(0));
    const netBurn     = Math.max(0, monthlyBurn - monthlyCashIn);
    const cashBalance = parseFloat(bd.cash_in) - totalCosts;
    const runway      = netBurn > 0 ? parseFloat((cashBalance / netBurn).toFixed(1)) : 99;

    // 5. Expense vs Revenue Growth
    // Compare first half of period vs second half
    const midDate = new Date((new Date(fromDate).getTime() + new Date(toDate).getTime()) / 2);
    const midStr  = midDate.toISOString().split('T')[0];

    const growthData = await query(
      `SELECT
         COALESCE((SELECT SUM(payment_received) FROM invoices WHERE status != 'cancelled' AND invoice_date >= DATE(?) AND invoice_date < DATE(?)), 0) AS rev_first,
         COALESCE((SELECT SUM(payment_received) FROM invoices WHERE status != 'cancelled' AND invoice_date >= DATE(?) AND invoice_date <= DATE(?)), 0) AS rev_second,
         COALESCE((SELECT SUM(amount) FROM expenses WHERE status IN ('approved','paid') AND expense_date >= DATE(?) AND expense_date < DATE(?)), 0) AS exp_first,
         COALESCE((SELECT SUM(amount) FROM expenses WHERE status IN ('approved','paid') AND expense_date >= DATE(?) AND expense_date <= DATE(?)), 0) AS exp_second,
         COALESCE((SELECT SUM(net_salary) FROM payroll WHERE payroll_month >= DATE_FORMAT(DATE(?), '%Y-%m-01') AND payroll_month < DATE(?)), 0) AS pay_first,
         COALESCE((SELECT SUM(net_salary) FROM payroll WHERE payroll_month >= DATE(?) AND payroll_month <= DATE(?)), 0) AS pay_second
       `,
      [fromDate, midStr, midStr, toDate, fromDate, midStr, midStr, toDate, fromDate, midStr, midStr, toDate]
    );
    const gd = growthData.rows[0];
    const revFirst  = parseFloat(gd.rev_first);
    const revSecond = parseFloat(gd.rev_second);
    const expFirst  = parseFloat(gd.exp_first) + parseFloat(gd.pay_first);
    const expSecond = parseFloat(gd.exp_second) + parseFloat(gd.pay_second);
    const revGrowth = revFirst > 0 ? parseFloat(((revSecond - revFirst) / revFirst * 100).toFixed(1)) : 0;
    const expGrowth = expFirst > 0 ? parseFloat(((expSecond - expFirst) / expFirst * 100).toFixed(1)) : 0;
    const scissorsWarning = expGrowth > revGrowth && expGrowth > 0;

    // 6. Break-Even Revenue
    // Fixed costs = payroll (relatively fixed for security agency)
    // Variable costs = expenses (equipment, transport, etc.)
    const fixedCostsMonthly = parseFloat((parseFloat(bd.payroll_cost) / monthsInRange).toFixed(0));
    const variableCostsMonthly = parseFloat((parseFloat(bd.expense_cost) / monthsInRange).toFixed(0));
    const variableRatio = monthlyCashIn > 0 ? variableCostsMonthly / monthlyCashIn : 0;
    const breakEven = variableRatio < 1 
      ? parseFloat((fixedCostsMonthly / (1 - variableRatio)).toFixed(0)) 
      : fixedCostsMonthly + variableCostsMonthly;
    const aboveBreakEven = monthlyCashIn >= breakEven;

    // 7. Salary Advance Tracking
    const advances = await query(
      `SELECT
         COALESCE(SUM(amount), 0) AS total_advanced
       FROM expenses
       WHERE category = 'salary_advance' AND status IN ('approved','paid')
         AND expense_date >= date(?) AND expense_date <= date(?)`,
      [fromDate, toDate]
    );
    const deductions = await query(
      `SELECT COALESCE(SUM(other_deductions), 0) AS total_recovered
       FROM payroll
       WHERE payroll_month >= DATE_FORMAT(DATE(?), '%Y-%m-01') AND payroll_month <= DATE(?)`,
      [fromDate, toDate]
    );
    const totalAdvanced  = parseFloat(advances.rows[0].total_advanced);
    const totalRecovered = parseFloat(deductions.rows[0].total_recovered);
    const advanceBalance = Math.max(0, totalAdvanced - totalRecovered);
    const recoveryRate   = totalAdvanced > 0 ? parseFloat((totalRecovered / totalAdvanced * 100).toFixed(1)) : 100;

    res.json({
      success: true,
      attendance: {
        rate: attendanceRate,
        present: parseInt(att.present),
        absent: parseInt(att.absent),
        leave: parseInt(att.on_leave),
        half_day: parseInt(att.half_day),
        total_working: totalWorking,
        absenteeism_cost: parseFloat(parseFloat(absentCost.rows[0].cost).toFixed(0)),
        by_client: clientAttendance.rows.map(r => ({
          client: r.client_name,
          total: parseInt(r.total),
          present: parseInt(r.present),
          absent: parseInt(r.absent),
          rate: parseInt(r.total) > 0 ? parseFloat((parseInt(r.present) / parseInt(r.total) * 100).toFixed(1)) : 0
        }))
      },
      revenue_per_employee: {
        per_month: revPerEmpPerMonth,
        total_revenue: totalRev,
        employee_count: empCount,
        avg_salary: parseFloat(parseFloat(rpe.avg_salary).toFixed(0)),
        margin_per_head: revPerEmpPerMonth - parseFloat(parseFloat(rpe.avg_salary).toFixed(0))
      },
      concentration: {
        data: concentrationData,
        top_client_pct: topClientPct,
        top3_pct: parseFloat(top3Pct.toFixed(1)),
        risk: concentrationRisk
      },
      burn_rate: {
        monthly_burn: monthlyBurn,
        monthly_cash_in: monthlyCashIn,
        net_burn: netBurn,
        cash_balance: parseFloat(cashBalance.toFixed(0)),
        runway_months: runway
      },
      growth: {
        revenue_growth: revGrowth,
        expense_growth: expGrowth,
        scissors_warning: scissorsWarning,
        rev_first_half: revFirst,
        rev_second_half: revSecond,
        exp_first_half: expFirst,
        exp_second_half: expSecond
      },
      break_even: {
        monthly_break_even: breakEven,
        monthly_revenue: monthlyCashIn,
        above_break_even: aboveBreakEven,
        fixed_costs: fixedCostsMonthly,
        variable_ratio: parseFloat((variableRatio * 100).toFixed(1))
      },
      salary_advances: {
        total_advanced: totalAdvanced,
        total_recovered: totalRecovered,
        outstanding_balance: advanceBalance,
        recovery_rate: recoveryRate
      }
    });
  } catch (error) {
    logError(error, typeof req !== 'undefined' ? req : {}, { feature: 'reports' });
    logger.error('Business analytics error:', error);
    res.status(500).json({ success: false, message: 'Failed to compute business analytics' });
  }
}

async function getCostPerGuard(req, res) {
  try {
    const { from_date, to_date } = req.query;
    const fromDate = from_date || `${new Date().getFullYear()}-01-01`;
    const toDate   = to_date   || new Date().toISOString().split('T')[0];

    const siteData = await query(
      `SELECT
         c.id,
         c.name AS client_name,
         c.monthly_rate,
         COUNT(e.id) AS guards_deployed,
         COALESCE((
           SELECT SUM(p.net_salary)
           FROM payroll p
           JOIN employees emp ON p.employee_id = emp.id
           WHERE emp.assigned_client_id = c.id
             AND DATE_FORMAT(p.payroll_month, '%Y-%m-01') <= DATE(?)
             AND LAST_DAY(p.payroll_month) >= DATE(?)
         ), 0) AS total_guard_cost,
         COALESCE((
           SELECT SUM(final_amount)
           FROM invoices
           WHERE client_id = c.id
             AND status != 'cancelled'
             AND invoice_date >= DATE(?)
             AND invoice_date <= DATE(?)
         ), 0) AS total_billed
       FROM clients c
       LEFT JOIN employees e ON e.assigned_client_id = c.id AND e.is_active = 1
       WHERE c.is_active = 1
       GROUP BY c.id, c.name, c.monthly_rate
       HAVING COUNT(e.id) > 0
       ORDER BY total_billed DESC`,
      [toDate, fromDate, fromDate, toDate]
    );

    // Calculate derived metrics
    const data = siteData.rows.map(r => {
      const billed = parseFloat(r.total_billed);
      const cost   = parseFloat(r.total_guard_cost);
      const guards = parseInt(r.guards_deployed);
      const profit = billed - cost;
      
      return {
        client_id: r.id,
        client_name: r.client_name,
        guards_deployed: guards,
        total_guard_cost: cost,
        cost_per_guard: guards > 0 ? parseFloat((cost / guards).toFixed(0)) : 0,
        monthly_billed: billed,
        site_margin_pct: billed > 0 ? parseFloat((profit / billed * 100).toFixed(1)) : 0,
        profit: profit
      };
    });

    res.json({ success: true, data });
  } catch (error) {
    logError(error, typeof req !== 'undefined' ? req : {}, { feature: 'reports' });
    logger.error('Cost per guard error:', error);
    res.status(500).json({ success: false, message: 'Failed to compute cost per guard' });
  }
}

module.exports = {
  getAdvancedMetrics,
  getAlerts,
  getMonthlyTrend,
  getReceivablesAging,
  getBusinessAnalytics,
  getCostPerGuard,
};
