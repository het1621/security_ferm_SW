/**
 * src/services/payroll/taxCalculator.js
 * 
 * Comprehensive Indian Income Tax Calculator.
 * Supports New Regime (FY 2025-26+) and Old Regime with:
 *  - Income tax slab computation (both regimes)
 *  - Section 80C/80D/80E/80CCD(1B)/24b deductions (old regime)
 *  - HRA exemption calculation (old regime)
 *  - Standard Deduction (both regimes)
 *  - Education Cess (4%)
 *  - Surcharge (50L+ income)
 *  - Section 87A Rebate
 *  - Professional Tax (state-wise)
 *  - Monthly TDS with YTD adjustment
 *  - Tax projection/planning
 */

const Decimal = require('decimal.js');
const { query } = require('../../database/connection');
const { getIndianFinancialYear } = require('../utils/dateCalculator');
const { getStatutoryRules, DEFAULT_FINANCIAL_YEAR, getFinancialYearFromMonth } = require('./statutoryConfig');
const logger = require('../../utils/logger');

class TaxCalculator {
  static NEW_REGIME_SLABS = getStatutoryRules(DEFAULT_FINANCIAL_YEAR).newRegime.slabs;
  static OLD_REGIME_SLABS = getStatutoryRules(DEFAULT_FINANCIAL_YEAR).oldRegime.slabs;
  static STANDARD_DEDUCTION_NEW = getStatutoryRules(DEFAULT_FINANCIAL_YEAR).newRegime.standardDeduction;
  static STANDARD_DEDUCTION_OLD = getStatutoryRules(DEFAULT_FINANCIAL_YEAR).oldRegime.standardDeduction;
  static SEC_80C_CAP = getStatutoryRules(DEFAULT_FINANCIAL_YEAR).oldRegime.deductionCaps.sec80C;
  static SEC_80D_SELF_CAP = getStatutoryRules(DEFAULT_FINANCIAL_YEAR).oldRegime.deductionCaps.sec80DSelf;
  static SEC_80D_PARENTS_CAP = getStatutoryRules(DEFAULT_FINANCIAL_YEAR).oldRegime.deductionCaps.sec80DParents;
  static SEC_80D_SENIOR_PARENTS_CAP = getStatutoryRules(DEFAULT_FINANCIAL_YEAR).oldRegime.deductionCaps.sec80DSeniorParents;
  static SEC_80CCD_NPS_CAP = getStatutoryRules(DEFAULT_FINANCIAL_YEAR).oldRegime.deductionCaps.sec80CCDNps;
  static SEC_24B_HOME_LOAN_CAP = getStatutoryRules(DEFAULT_FINANCIAL_YEAR).oldRegime.deductionCaps.sec24BHomeLoan;
  static REBATE_87A_NEW_LIMIT = getStatutoryRules(DEFAULT_FINANCIAL_YEAR).newRegime.rebate87ALimit;
  static REBATE_87A_OLD_LIMIT = getStatutoryRules(DEFAULT_FINANCIAL_YEAR).oldRegime.rebate87ALimit;
  static EDUCATION_CESS_RATE = getStatutoryRules(DEFAULT_FINANCIAL_YEAR).educationCessRate;

  computeAnnualTax(params) {
    const {
      grossAnnualIncome,
      regime = 'new',
      basicAnnual = 0,
      hraAnnual = 0,
      daAnnual = 0,
      declarations = {},
      financialYear = DEFAULT_FINANCIAL_YEAR,
    } = params;

    const rules = getStatutoryRules(financialYear);
    const regimeCfg = regime === 'new' ? rules.newRegime : rules.oldRegime;
    const caps = rules.oldRegime.deductionCaps;
    const D = (v) => new Decimal(v || 0);
    const gross = D(grossAnnualIncome);

    const stdDeduction = D(regimeCfg.standardDeduction);
    let totalExemptions = stdDeduction;

    let hraExemption = D(0);
    if (regime === 'old' && hraAnnual > 0) {
      hraExemption = this._calculateHRAExemption(
        D(basicAnnual), D(daAnnual), D(hraAnnual),
        D(declarations.hra_rent_paid_annual || 0),
        declarations.hra_city_type || 'non_metro'
      );
      totalExemptions = totalExemptions.plus(hraExemption);
    }

    let sec80c = D(0), sec80d = D(0), sec80e = D(0), sec80ccd = D(0), sec24b = D(0);

    if (regime === 'old') {
      const total80c = D(declarations.sec_80c_ppf || 0)
        .plus(declarations.sec_80c_elss || 0)
        .plus(declarations.sec_80c_lic || 0)
        .plus(declarations.sec_80c_nsc || 0)
        .plus(declarations.sec_80c_tuition || 0)
        .plus(declarations.sec_80c_home_loan_principal || 0)
        .plus(declarations.sec_80c_others || 0);
      sec80c = Decimal.min(total80c, caps.sec80C);

      const selfCap = D(caps.sec80DSelf);
      const parentCap = declarations.sec_80d_senior_parents > 0
        ? D(caps.sec80DSeniorParents)
        : D(caps.sec80DParents);
      sec80d = Decimal.min(D(declarations.sec_80d_self || 0), selfCap)
        .plus(Decimal.min(D(declarations.sec_80d_parents || 0).plus(declarations.sec_80d_senior_parents || 0), parentCap));

      sec80e = D(declarations.sec_80e_education_loan || 0);
      sec80ccd = Decimal.min(D(declarations.sec_80ccd_nps || 0), caps.sec80CCDNps);
      sec24b = Decimal.min(D(declarations.sec_24b_home_loan_interest || 0), caps.sec24BHomeLoan);

      totalExemptions = totalExemptions.plus(sec80c).plus(sec80d).plus(sec80e).plus(sec80ccd).plus(sec24b);
    }

    const taxableIncome = Decimal.max(gross.minus(totalExemptions), 0);
    const taxOnIncome = this._computeSlabTax(taxableIncome, regimeCfg.slabs);
    let surcharge = this._computeSurcharge(taxOnIncome, taxableIncome, rules.surchargeBands);
    const taxPlusSurcharge = taxOnIncome.plus(surcharge);
    let educationCess = taxPlusSurcharge.times(rules.educationCessRate).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
    let totalTax = taxPlusSurcharge.plus(educationCess);

    if (taxableIncome.lessThanOrEqualTo(regimeCfg.rebate87ALimit)) {
      surcharge = D(0);
      educationCess = D(0);
      totalTax = D(0);
    }

    return {
      financial_year: rules.financialYear,
      ca_sign_off_status: rules.caSignOffStatus,
      regime,
      gross_annual_income: this._toFloat(gross),
      standard_deduction: this._toFloat(stdDeduction),
      hra_exemption: this._toFloat(hraExemption),
      sec_80c_total: this._toFloat(sec80c),
      sec_80d_total: this._toFloat(sec80d),
      sec_80e_total: this._toFloat(sec80e),
      sec_80ccd_nps: this._toFloat(sec80ccd),
      sec_24b_home_loan: this._toFloat(sec24b),
      total_exemptions: this._toFloat(totalExemptions),
      taxable_income: this._toFloat(taxableIncome),
      tax_on_income: this._toFloat(taxOnIncome),
      surcharge: this._toFloat(surcharge),
      education_cess: this._toFloat(educationCess),
      total_annual_tax: this._toFloat(totalTax),
      monthly_tds: this._toFloat(totalTax.dividedBy(12).toDecimalPlaces(2, Decimal.ROUND_HALF_UP)),
      effective_rate: gross.greaterThan(0)
        ? this._toFloat(totalTax.dividedBy(gross).times(100).toDecimalPlaces(2, Decimal.ROUND_HALF_UP))
        : 0,
    };
  }

  computeMonthlyTDS(params) {
    const { grossAnnualIncome, regime, basicAnnual, hraAnnual, daAnnual,
            declarations, currentMonth, tdsAlreadyDeducted = 0, financialYear } = params;

    const [year, month] = currentMonth.split('-').map(Number);
    const fy = financialYear || getFinancialYearFromMonth(year, month);

    const tax = this.computeAnnualTax({
      grossAnnualIncome, regime, basicAnnual, hraAnnual, daAnnual, declarations, financialYear: fy,
    });

    const D = (v) => new Decimal(v || 0);
    const monthOfFY = month >= 4 ? month - 3 : month + 9;
    const monthsRemaining = Math.max(1, 13 - monthOfFY);

    const totalTax = D(tax.total_annual_tax);
    const alreadyDeducted = D(tdsAlreadyDeducted);
    const remainingTax = Decimal.max(totalTax.minus(alreadyDeducted), 0);
    const monthlyTDS = remainingTax.dividedBy(monthsRemaining).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);

    return {
      ...tax,
      months_remaining: monthsRemaining,
      tds_already_deducted: this._toFloat(alreadyDeducted),
      remaining_tax: this._toFloat(remainingTax),
      monthly_tds: this._toFloat(monthlyTDS),
    };
  }

  // Tax Comparison (New vs Old Regime)
  compareRegimes(params) {
    const newTax = this.computeAnnualTax({ ...params, regime: 'new' });
    const oldTax = this.computeAnnualTax({ ...params, regime: 'old' });

    const savings = Math.abs(newTax.total_annual_tax - oldTax.total_annual_tax);
    const recommended = newTax.total_annual_tax <= oldTax.total_annual_tax ? 'new' : 'old';

    return {
      new_regime: newTax,
      old_regime: oldTax,
      recommended,
      annual_savings: savings,
      monthly_savings: parseFloat((savings / 12).toFixed(2)),
    };
  }

  // Professional Tax Lookup
  async getProfessionalTax(state, monthlySalary) {
    const result = await query(
      `SELECT monthly_tax FROM professional_tax_rates
       WHERE state = ? AND min_salary <= ?
         AND (max_salary IS NULL OR max_salary >= ?)
         AND is_active = 1
       ORDER BY min_salary DESC LIMIT 1`,
      [state, monthlySalary, monthlySalary]
    );
    return result.rows.length > 0 ? parseFloat(result.rows[0].monthly_tax) : 0;
  }

  // Tax Declaration CRUD
  async getDeclaration(employeeId, financialYear) {
    const result = await query(
      `SELECT * FROM employee_tax_declarations WHERE employee_id = ? AND financial_year = ?`,
      [employeeId, financialYear]
    );
    return result.rows[0] || null;
  }

  async saveDeclaration(employeeId, financialYear, data) {
    const existing = await this.getDeclaration(employeeId, financialYear);

    const fields = [
      'tax_regime', 'sec_80c_ppf', 'sec_80c_elss', 'sec_80c_lic', 'sec_80c_nsc',
      'sec_80c_tuition', 'sec_80c_home_loan_principal', 'sec_80c_others',
      'sec_80d_self', 'sec_80d_parents', 'sec_80d_senior_parents',
      'sec_80e_education_loan', 'sec_24b_home_loan_interest',
      'hra_rent_paid_annual', 'hra_city_type', 'sec_80ccd_nps',
      'professional_tax_annual', 'notes',
    ];

    if (existing) {
      const setClauses = [];
      const params = [];
      for (const f of fields) {
        if (data[f] !== undefined) {
          setClauses.push(`${f} = ?`);
          params.push(data[f]);
        }
      }
      if (setClauses.length === 0) return existing;
      setClauses.push('updated_at = CURRENT_TIMESTAMP');
      params.push(existing.id);
      await query(
        `UPDATE employee_tax_declarations SET ${setClauses.join(', ')} WHERE id = ?`,
        params
      );
      return this.getDeclaration(employeeId, financialYear);
    }

    const insertFields = ['employee_id', 'financial_year'];
    const values = [employeeId, financialYear];
    for (const f of fields) {
      if (data[f] !== undefined) {
        insertFields.push(f);
        values.push(data[f]);
      }
    }
    const placeholders = values.map(() => '?').join(', ');
    await query(
      `INSERT INTO employee_tax_declarations (${insertFields.join(', ')}) VALUES (${placeholders})`,
      values
    );
    return this.getDeclaration(employeeId, financialYear);
  }

  async submitDeclaration(employeeId, financialYear) {
    await query(
      `UPDATE employee_tax_declarations SET status = 'submitted', updated_at = CURRENT_TIMESTAMP
       WHERE employee_id = ? AND financial_year = ? AND status = 'draft'`,
      [employeeId, financialYear]
    );
    return this.getDeclaration(employeeId, financialYear);
  }

  async verifyDeclaration(employeeId, financialYear, verifierId) {
    await query(
      `UPDATE employee_tax_declarations SET status = 'verified', verified_by = ?, 
       verified_at = CURRENT_TIMESTAMP, updated_at = CURRENT_TIMESTAMP
       WHERE employee_id = ? AND financial_year = ? AND status = 'submitted'`,
      [verifierId, employeeId, financialYear]
    );
    return this.getDeclaration(employeeId, financialYear);
  }

  // Log Tax Computation
  async logComputation(employeeId, payrollMonth, taxResult) {
    const fy = getIndianFinancialYear(new Date(payrollMonth + '-01'));
    await query(
      `INSERT INTO tax_computation_log 
        (employee_id, payroll_month, financial_year, tax_regime,
         gross_annual_income, standard_deduction, hra_exemption,
         sec_80c_total, sec_80d_total, other_deductions, taxable_income,
         tax_on_income, education_cess, surcharge, total_annual_tax,
         months_remaining, tds_already_deducted, monthly_tds, professional_tax_monthly)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      [
        employeeId, payrollMonth, fy, taxResult.regime,
        taxResult.gross_annual_income, taxResult.standard_deduction, taxResult.hra_exemption || 0,
        taxResult.sec_80c_total || 0, taxResult.sec_80d_total || 0,
        (taxResult.sec_80e_total || 0) + (taxResult.sec_80ccd_nps || 0) + (taxResult.sec_24b_home_loan || 0),
        taxResult.taxable_income, taxResult.tax_on_income,
        taxResult.education_cess, taxResult.surcharge, taxResult.total_annual_tax,
        taxResult.months_remaining || 12, taxResult.tds_already_deducted || 0,
        taxResult.monthly_tds, 0,
      ]
    );
  }

  async getTaxHistory(employeeId, financialYear) {
    const result = await query(
      `SELECT * FROM tax_computation_log 
       WHERE employee_id = ? AND financial_year = ?
       ORDER BY payroll_month ASC`,
      [employeeId, financialYear]
    );
    return result.rows;
  }

  // Private Helpers

  _computeSlabTax(taxableIncome, slabs) {
    let tax = new Decimal(0);
    for (const slab of slabs) {
      const min = new Decimal(slab.min);
      const max = slab.max === Infinity || slab.max >= 9999999999 ? new Decimal('999999999999') : new Decimal(slab.max);
      if (taxableIncome.greaterThan(min)) {
        const slabAmount = Decimal.min(taxableIncome, max).minus(min);
        tax = tax.plus(slabAmount.times(slab.rate));
      }
    }
    return tax.toDecimalPlaces(2);
  }

  _computeSurcharge(taxAmount, taxableIncome, surchargeBands = getStatutoryRules(DEFAULT_FINANCIAL_YEAR).surchargeBands) {
    const D = (v) => new Decimal(v || 0);
    for (const band of surchargeBands) {
      if (taxableIncome.greaterThan(band.threshold)) {
        return taxAmount.times(band.rate).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
      }
    }
    return D(0);
  }

  _calculateHRAExemption(basic, da, hra, rentPaid, cityType) {
    // HRA Exemption = minimum of:
    // 1) Actual HRA received
    // 2) 50% (metro) or 40% (non-metro) of (Basic + DA)
    // 3) Rent paid - 10% of (Basic + DA)
    const D = (v) => new Decimal(v || 0);
    const basicPlusDa = basic.plus(da);
    const cityPct = cityType === 'metro' ? 0.50 : 0.40;

    const opt1 = hra;
    const opt2 = basicPlusDa.times(cityPct).toDecimalPlaces(2);
    const opt3 = Decimal.max(rentPaid.minus(basicPlusDa.times(0.10)), 0).toDecimalPlaces(2);

    return Decimal.min(opt1, opt2, opt3).toDecimalPlaces(2);
  }

  _toFloat(decimal) {
    return parseFloat(new Decimal(decimal || 0).toDecimalPlaces(2).toString());
  }
}

module.exports = new TaxCalculator();
