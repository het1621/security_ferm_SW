const Decimal = require('decimal.js');
const { query } = require('../../database/connection');
const taxCalculator = require('./taxCalculator');
const { getStatutoryRules, getFinancialYearFromMonth } = require('./statutoryConfig');

const ROUND_MODE = Decimal.ROUND_HALF_UP;
const D = (v) => new Decimal(v || 0);
const toMoney = (dec) => parseFloat(D(dec).toDecimalPlaces(2, ROUND_MODE).toString());

function validationError(message) {
  const err = new Error(message);
  err.statusCode = 400;
  return err;
}

/**
 * Validate YYYY-MM or YYYY-MM-DD and return calendar metadata including leap-year day count.
 */
function parsePayrollMonth(input) {
  if (typeof input !== 'string') {
    throw validationError('payroll_month is required (expected YYYY-MM or YYYY-MM-01).');
  }
  const match = input.trim().match(/^(\d{4})-(\d{2})(?:-(\d{2}))?$/);
  if (!match) {
    throw validationError(`Invalid payroll_month '${input}'. Expected YYYY-MM or YYYY-MM-01.`);
  }
  const year = parseInt(match[1], 10);
  const month = parseInt(match[2], 10);
  if (month < 1 || month > 12 || year < 2000 || year > 2100) {
    throw validationError(`Out-of-range payroll_month '${input}'.`);
  }
  const daysInMonth = new Date(Date.UTC(year, month, 0)).getUTCDate();
  if (match[3]) {
    const day = parseInt(match[3], 10);
    if (day < 1 || day > daysInMonth) {
      throw validationError(`Invalid day in payroll_month '${input}'.`);
    }
  }
  const ym = `${year}-${String(month).padStart(2, '0')}`;
  return {
    year,
    month,
    ym,
    monthStart: `${ym}-01`,
    monthEnd: `${ym}-${String(daysInMonth).padStart(2, '0')}`,
    daysInMonth,
    financialYear: getFinancialYearFromMonth(year, month),
  };
}

/**
 * Single source of truth for payroll earnings, PF, ESI, TDS, PT, and net salary.
 * Pure function (no DB access) using Decimal.js throughout.
 */
function calculatePayrollBreakdown({
  employeeId,
  payrollMonth,
  daysWorked,
  salaryStructure,
  ledgerAdjustments = [],
  declarations = {},
  taxRegime = 'new',
  ytdTdsDeducted,
  professionalTaxMonthly = 0,
  capPfAtStatutory = false,
  financialYear,
}) {
  if (!salaryStructure || salaryStructure.base_salary === undefined || salaryStructure.base_salary === null) {
    throw validationError('A salary structure with base_salary is required for payroll calculation.');
  }

  const period = parsePayrollMonth(payrollMonth);
  const fy = financialYear || period.financialYear;
  const rules = getStatutoryRules(fy);

  const effectiveDaysDec =
    daysWorked === undefined || daysWorked === null
      ? D(period.daysInMonth)
      : D(daysWorked);

  if (!effectiveDaysDec.isFinite() || effectiveDaysDec.lessThan(0)) {
    throw validationError('days_worked must be a non-negative number.');
  }
  if (effectiveDaysDec.greaterThan(period.daysInMonth)) {
    throw validationError(
      `days_worked (${effectiveDaysDec.toString()}) cannot exceed days in ${period.ym} (${period.daysInMonth}).`
    );
  }

  const ratio = effectiveDaysDec.dividedBy(period.daysInMonth);
  const absentDays = Math.max(0, D(period.daysInMonth).minus(effectiveDaysDec).toNumber());

  let customAdditions = D(0);
  let customDeductions = D(0);
  for (const adj of ledgerAdjustments) {
    if (adj.type === 'addition') customAdditions = customAdditions.plus(D(adj.amount));
    if (adj.type === 'deduction') customDeductions = customDeductions.plus(D(adj.amount));
  }

  const baseSalary = D(salaryStructure.base_salary).times(ratio).toDecimalPlaces(2, ROUND_MODE);
  const da = D(salaryStructure.dearness_allowance).times(ratio).toDecimalPlaces(2, ROUND_MODE);
  const hra = D(salaryStructure.house_rent_allowance).times(ratio).toDecimalPlaces(2, ROUND_MODE);
  const otherAllowProrated = D(salaryStructure.other_allowances).times(ratio).toDecimalPlaces(2, ROUND_MODE);
  const otherAllowTotal = otherAllowProrated.plus(customAdditions).toDecimalPlaces(2, ROUND_MODE);

  const earnings = [
    { code: 'BASIC', name: 'Basic Salary', amount: toMoney(baseSalary), order: 1 },
  ];
  if (hra.greaterThan(0)) {
    earnings.push({ code: 'HRA', name: 'House Rent Allowance', amount: toMoney(hra), order: 2 });
  }
  if (da.greaterThan(0)) {
    earnings.push({ code: 'DA', name: 'Dearness Allowance', amount: toMoney(da), order: 3 });
  }
  if (otherAllowTotal.greaterThan(0)) {
    earnings.push({ code: 'SPECIAL', name: 'Special / Other Allowances', amount: toMoney(otherAllowTotal), order: 4 });
  }

  const grossSalary = baseSalary.plus(da).plus(hra).plus(otherAllowTotal).toDecimalPlaces(2, ROUND_MODE);

  const contractualMonthlyGross = D(salaryStructure.base_salary)
    .plus(D(salaryStructure.dearness_allowance))
    .plus(D(salaryStructure.house_rent_allowance))
    .plus(D(salaryStructure.other_allowances));

  const deductions = [];

  // PF: applied on prorated basic (capped at statutory ₹15,000 ceiling only if opted in)
  const pfRatePct =
    salaryStructure.pf_percentage !== undefined && salaryStructure.pf_percentage !== null
      ? D(salaryStructure.pf_percentage)
      : D(rules.pf.employeeRate).times(100);
  const pfWage = capPfAtStatutory
    ? Decimal.min(baseSalary, D(rules.pf.wageCeiling).times(ratio))
    : baseSalary;
  const pfDeduction = pfWage.times(pfRatePct).dividedBy(100).toDecimalPlaces(2, ROUND_MODE);
  if (pfDeduction.greaterThan(0)) {
    deductions.push({ code: 'PF_EE', name: 'Provident Fund (Employee)', amount: toMoney(pfDeduction), order: 10 });
  }

  // ESI: governed by statutory wage ceiling (₹21,000/month contractual gross)
  const esiApplicable = Boolean(salaryStructure.esi_applicable);
  const esiEligible = esiApplicable && contractualMonthlyGross.lessThanOrEqualTo(rules.esi.grossWageCeiling);
  const esiDeduction = esiEligible
    ? grossSalary.times(rules.esi.employeeRate).toDecimalPlaces(2, ROUND_MODE)
    : D(0);
  if (esiDeduction.greaterThan(0)) {
    deductions.push({ code: 'ESI_EE', name: 'ESI (Employee)', amount: toMoney(esiDeduction), order: 11 });
  }

  // Income Tax (TDS): always delegates to TaxCalculator backed by versioned statutoryConfig
  let taxDeduction = D(0);
  let taxBreakdown = null;
  if (salaryStructure.income_tax_applicable) {
    const taxInput = {
      grossAnnualIncome: grossSalary.times(12).toNumber(),
      regime: taxRegime || declarations.tax_regime || 'new',
      basicAnnual: baseSalary.times(12).toNumber(),
      hraAnnual: hra.times(12).toNumber(),
      daAnnual: da.times(12).toNumber(),
      declarations,
      financialYear: fy,
    };
    if (ytdTdsDeducted !== undefined && ytdTdsDeducted !== null) {
      taxBreakdown = taxCalculator.computeMonthlyTDS({
        ...taxInput,
        currentMonth: period.ym,
        tdsAlreadyDeducted: ytdTdsDeducted,
      });
    } else {
      taxBreakdown = taxCalculator.computeAnnualTax(taxInput);
    }
    taxDeduction = D(taxBreakdown.monthly_tds).toDecimalPlaces(2, ROUND_MODE);
    if (taxDeduction.greaterThan(0)) {
      deductions.push({ code: 'TDS', name: 'Tax Deducted at Source', amount: toMoney(taxDeduction), order: 13 });
    }
  }

  const ptDeduction = D(professionalTaxMonthly).toDecimalPlaces(2, ROUND_MODE);
  if (ptDeduction.greaterThan(0)) {
    deductions.push({ code: 'PT', name: 'Professional Tax', amount: toMoney(ptDeduction), order: 14 });
  }

  const customDedRounded = customDeductions.toDecimalPlaces(2, ROUND_MODE);
  if (customDedRounded.greaterThan(0)) {
    deductions.push({ code: 'ADV', name: 'Ledger Deductions / Advances', amount: toMoney(customDedRounded), order: 15 });
  }

  const totalDeductions = pfDeduction
    .plus(esiDeduction)
    .plus(taxDeduction)
    .plus(ptDeduction)
    .plus(customDedRounded)
    .toDecimalPlaces(2, ROUND_MODE);
  const netSalary = grossSalary.minus(totalDeductions).toDecimalPlaces(2, ROUND_MODE);

  if (netSalary.lessThan(0)) {
    throw validationError(
      `Deductions (₹${totalDeductions.toString()}) exceed Gross Salary (₹${grossSalary.toString()}). Cannot generate negative net pay.`
    );
  }

  return {
    employee_id: employeeId,
    payroll_month: period.ym,
    payroll_month_date: period.monthStart,
    financial_year: fy,
    ca_sign_off_status: rules.caSignOffStatus,
    days_in_month: period.daysInMonth,
    days_worked: parseFloat(effectiveDaysDec.toString()),
    days_absent: absentDays,
    days_leave: 0,
    base_salary: toMoney(baseSalary),
    da_amount: toMoney(da),
    hra_amount: toMoney(hra),
    other_allowances: toMoney(otherAllowTotal),
    gross_salary: toMoney(grossSalary),
    pf_deduction: toMoney(pfDeduction),
    esi_deduction: toMoney(esiDeduction),
    esi_eligible: esiEligible,
    tax_deduction: toMoney(taxDeduction),
    professional_tax_deduction: toMoney(ptDeduction),
    other_deductions: toMoney(customDedRounded),
    total_deductions: toMoney(totalDeductions),
    net_salary: toMoney(netSalary),
    earnings,
    deductions,
    tax_breakdown: taxBreakdown,
    adjustments: JSON.stringify(ledgerAdjustments),
  };
}

/**
 * Attendance-fed days_worked calculation (present = 1, half_day = 0.5).
 * Returns null when no attendance rows exist so callers can choose whether to default or error.
 */
async function getAttendanceDaysWorked(employeeId, payrollMonth) {
  const period = parsePayrollMonth(payrollMonth);
  const res = await query(
    `SELECT
       COUNT(*) AS row_count,
       COALESCE(SUM(
         CASE
           WHEN status = 'present' THEN 1
           WHEN status = 'half_day' THEN 0.5
           ELSE 0
         END
       ), 0) AS worked_days
     FROM attendance
     WHERE employee_id = ? AND attendance_date >= ? AND attendance_date <= ?`,
    [employeeId, period.monthStart, period.monthEnd]
  );
  const row = res.rows[0];
  if (!row || Number(row.row_count) === 0) {
    return null;
  }
  return Math.min(period.daysInMonth, parseFloat(row.worked_days));
}

async function calculatePayrollForEmployee(employeeId, payrollMonth, daysWorkedOverride) {
  const period = parsePayrollMonth(payrollMonth);

  const empResult = await query(
    `SELECT e.*, ss.id AS struct_id, ss.base_salary, ss.dearness_allowance,
            ss.house_rent_allowance, ss.other_allowances, ss.pf_percentage,
            ss.esi_applicable, ss.income_tax_applicable, ss.name AS structure_name
     FROM employees e
     LEFT JOIN salary_structures ss ON e.salary_structure_id = ss.id
     WHERE e.id = ? AND e.is_active = 1`,
    [employeeId]
  );
  if (empResult.rows.length === 0) {
    const err = new Error(`Employee ${employeeId} not found or inactive`);
    err.statusCode = 404;
    throw err;
  }
  const emp = empResult.rows[0];
  if (!emp.base_salary) {
    throw validationError(`No salary structure assigned to employee ${emp.full_name}`);
  }

  let effectiveDays = daysWorkedOverride;
  if (effectiveDays === undefined || effectiveDays === null) {
    const attDays = await getAttendanceDaysWorked(employeeId, period.ym);
    effectiveDays = attDays !== null ? attDays : period.daysInMonth;
  }

  const ledgerResult = await query(
    'SELECT * FROM employee_ledger WHERE employee_id = ? AND payroll_id IS NULL',
    [employeeId]
  );

  const declaration = (await taxCalculator.getDeclaration(employeeId, period.financialYear)) || {};
  const regime = declaration.tax_regime || emp.tax_regime || 'new';

  const breakdown = calculatePayrollBreakdown({
    employeeId,
    payrollMonth: period.ym,
    daysWorked: effectiveDays,
    salaryStructure: emp,
    ledgerAdjustments: ledgerResult.rows,
    declarations: declaration,
    taxRegime: regime,
    financialYear: period.financialYear,
  });

  return { employee: emp, breakdown };
}

module.exports = {
  parsePayrollMonth,
  calculatePayrollBreakdown,
  getAttendanceDaysWorked,
  calculatePayrollForEmployee,
};
