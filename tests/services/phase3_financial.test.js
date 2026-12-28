const { calculatePayrollBreakdown, parsePayrollMonth } = require('../../src/services/payroll/payrollCalculator');
const { getStatutoryRules } = require('../../src/services/payroll/statutoryConfig');
const taxCalculator = require('../../src/services/payroll/taxCalculator');
const {
  calculateInvoiceAmounts,
  calculateProratedSubtotal,
  resolveTaxConfig,
} = require('../../src/services/invoicing/invoiceCalculator');

describe('Phase 3 Financial Correctness', () => {
  describe('FIN-01: Single canonical payroll calculator & versioned statutory config', () => {
    test('marks FY 2025-26 and FY 2026-27 rules as PENDING_CA_SIGNOFF', () => {
      expect(getStatutoryRules('2025-26').caSignOffStatus).toBe('PENDING_CA_SIGNOFF');
      expect(getStatutoryRules('2026-27').caSignOffStatus).toBe('PENDING_CA_SIGNOFF');
      expect(() => getStatutoryRules('1999-00')).toThrow(/unsupported financial year/i);
    });

    test('validates payroll month and leap years strictly', () => {
      expect(parsePayrollMonth('2024-02').daysInMonth).toBe(29);
      expect(parsePayrollMonth('2026-02').daysInMonth).toBe(28);
      expect(parsePayrollMonth('2026-04-01').financialYear).toBe('2026-27');
      expect(parsePayrollMonth('2026-03-01').financialYear).toBe('2025-26');
      expect(() => parsePayrollMonth('2026-13')).toThrow(/out-of-range/i);
      expect(() => parsePayrollMonth('invalid')).toThrow(/invalid payroll_month/i);
    });

    test('rejects days_worked greater than days in the selected month', () => {
      expect(() =>
        calculatePayrollBreakdown({
          employeeId: 1,
          payrollMonth: '2026-02',
          daysWorked: 29,
          salaryStructure: { base_salary: 18000, pf_percentage: 12 },
        })
      ).toThrow(/cannot exceed days in 2026-02 \(28\)/i);
    });

    test('matches exact PF, ESI eligibility ceiling (₹21,000), and TDS delegation', () => {
      // Eligible for ESI: monthly gross = 18000 + 2000 = 20000 <= 21000
      const esiYes = calculatePayrollBreakdown({
        employeeId: 1,
        payrollMonth: '2026-04',
        daysWorked: 30,
        salaryStructure: {
          base_salary: 18000,
          dearness_allowance: 2000,
          house_rent_allowance: 0,
          other_allowances: 0,
          pf_percentage: 12,
          esi_applicable: 1,
          income_tax_applicable: 0,
        },
      });
      expect(esiYes.gross_salary).toBe(20000);
      expect(esiYes.pf_deduction).toBe(2160);
      expect(esiYes.esi_eligible).toBe(true);
      expect(esiYes.esi_deduction).toBe(150);
      expect(esiYes.tax_deduction).toBe(0);
      expect(esiYes.net_salary).toBe(17690);
      expect(esiYes.ca_sign_off_status).toBe('PENDING_CA_SIGNOFF');

      // Not eligible for ESI: monthly gross = 20000 + 2000 = 22000 > 21000
      const esiNo = calculatePayrollBreakdown({
        employeeId: 2,
        payrollMonth: '2026-04',
        daysWorked: 15,
        salaryStructure: {
          base_salary: 20000,
          dearness_allowance: 2000,
          house_rent_allowance: 0,
          other_allowances: 0,
          pf_percentage: 12,
          esi_applicable: 1,
          income_tax_applicable: 0,
        },
      });
      expect(esiNo.esi_eligible).toBe(false);
      expect(esiNo.esi_deduction).toBe(0);
      expect(esiNo.gross_salary).toBe(11000);
    });

    test('high-income TDS matches TaxCalculator (with 4% cess) identically', () => {
      const payroll = calculatePayrollBreakdown({
        employeeId: 3,
        payrollMonth: '2025-05',
        daysWorked: 31,
        salaryStructure: {
          base_salary: 100000,
          dearness_allowance: 25000,
          house_rent_allowance: 0,
          other_allowances: 0,
          pf_percentage: 12,
          esi_applicable: 0,
          income_tax_applicable: 1,
        },
      });
      const tax = taxCalculator.computeAnnualTax({
        grossAnnualIncome: 125000 * 12, // 15L
        regime: 'new',
        basicAnnual: 100000 * 12,
        daAnnual: 25000 * 12,
        hraAnnual: 0,
        financialYear: '2025-26',
      });
      expect(payroll.tax_deduction).toBe(tax.monthly_tds);
      expect(payroll.tax_deduction).toBe(8125); // 97,500 / 12
    });

    test('rebate under 87A zeroes surcharge, cess, and total annual tax', () => {
      const r = taxCalculator.computeAnnualTax({ grossAnnualIncome: 1200000, regime: 'new', financialYear: '2025-26' });
      expect(r.total_annual_tax).toBe(0);
      expect(r.education_cess).toBe(0);
      expect(r.surcharge).toBe(0);
    });

    test('rejects negative net pay when deductions exceed gross', () => {
      expect(() =>
        calculatePayrollBreakdown({
          employeeId: 4,
          payrollMonth: '2026-04',
          daysWorked: 5,
          salaryStructure: { base_salary: 15000, pf_percentage: 12 },
          ledgerAdjustments: [{ type: 'deduction', amount: 5000 }],
        })
      ).toThrow(/negative net pay/i);
    });

    test('zero days worked yields zero earnings and zero net pay', () => {
      const r = calculatePayrollBreakdown({
        employeeId: 5,
        payrollMonth: '2026-04',
        daysWorked: 0,
        salaryStructure: { base_salary: 20000, pf_percentage: 12, esi_applicable: 1, income_tax_applicable: 1 },
      });
      expect(r.gross_salary).toBe(0);
      expect(r.total_deductions).toBe(0);
      expect(r.net_salary).toBe(0);
    });
  });

  describe('FIN-02: Cross-month invoice proration & unified tax_type/tax_rate', () => {
    test('two full months across Jan (31) and Feb (28) equal exactly 2x monthly_rate', () => {
      const res = calculateProratedSubtotal(30000, '2026-01-01', '2026-02-28');
      expect(res.daysInPeriod).toBe(59);
      expect(res.slices).toHaveLength(2);
      expect(res.amount_subtotal.toNumber()).toBe(60000);
    });

    test('leap-year Feb 2024 full month equals exact monthly_rate', () => {
      const res = calculateProratedSubtotal(31000, '2024-02-01', '2024-02-29');
      expect(res.daysInPeriod).toBe(29);
      expect(res.amount_subtotal.toNumber()).toBe(31000);
    });

    test('partial cross-month range divides each month slice by its own length', () => {
      // Jan 31 (1/31 * 31000 = 1000) + Feb 1..14 (14/28 * 31000 = 15500) => 16500
      const res = calculateProratedSubtotal(31000, '2026-01-31', '2026-02-14');
      expect(res.amount_subtotal.toNumber()).toBe(16500);
    });

    test('infers cgst_sgst or igst when tax_rate > 0 and tax_type is omitted', () => {
      expect(resolveTaxConfig({ tax_rate: 18 })).toEqual({ tax_type: 'cgst_sgst', tax_rate: 18 });
      expect(
        resolveTaxConfig({ tax_rate: 18, client_state_code: '27', org_state_code: '24' })
      ).toEqual({ tax_type: 'igst', tax_rate: 18 });
      expect(resolveTaxConfig({ tax_type: 'GST_18' })).toEqual({ tax_type: 'cgst_sgst', tax_rate: 18 });
    });

    test('computes CGST+SGST, IGST, and RCM accurately and rejects discount > subtotal', () => {
      const intra = calculateInvoiceAmounts(10000, '2026-04-01', '2026-04-30', 'cgst_sgst', 1000, false, { tax_rate: 18 });
      expect(intra.taxable_amount).toBe(9000);
      expect(intra.cgst_amount).toBe(810);
      expect(intra.sgst_amount).toBe(810);
      expect(intra.final_amount).toBe(10620);

      const igst = calculateInvoiceAmounts(10000, '2026-04-01', '2026-04-30', 'igst', 0, false, { tax_rate: 18 });
      expect(igst.igst_amount).toBe(1800);
      expect(igst.final_amount).toBe(11800);

      const rcm = calculateInvoiceAmounts(10000, '2026-04-01', '2026-04-30', 'cgst_sgst', 0, true, { tax_rate: 18 });
      expect(rcm.tax_amount).toBe(1800);
      expect(rcm.final_amount).toBe(10000);

      expect(() =>
        calculateInvoiceAmounts(10000, '2026-04-01', '2026-04-30', 'none', 15000, false)
      ).toThrow(/discount_amount cannot exceed subtotal/i);
      expect(() =>
        calculateInvoiceAmounts(10000, '2026-05-01', '2026-04-01', 'none', 0, false)
      ).toThrow(/on or before/i);
    });
  });
});
