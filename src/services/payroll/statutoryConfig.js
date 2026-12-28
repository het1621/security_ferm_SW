/**
 * Versioned Indian statutory payroll & tax rules by financial year.
 *
 * IMPORTANT: All rates and thresholds MUST be signed off by a qualified
 * Chartered Accountant before generating authoritative payroll or TDS filings.
 */

const STATUTORY_RULES = {
  '2025-26': {
    financialYear: '2025-26',
    caSignOffStatus: 'PENDING_CA_SIGNOFF',
    reviewedBy: null,
    reviewedAt: null,
    pf: {
      employeeRate: 0.12,
      employerPfRate: 0.0367,
      employerEpsRate: 0.0833,
      wageCeiling: 15000,
    },
    esi: {
      employeeRate: 0.0075,
      employerRate: 0.0325,
      grossWageCeiling: 21000,
    },
    educationCessRate: 0.04,
    newRegime: {
      standardDeduction: 75000,
      rebate87ALimit: 1200000,
      slabs: [
        { min: 0,       max: 400000,     rate: 0 },
        { min: 400000,  max: 800000,     rate: 0.05 },
        { min: 800000,  max: 1200000,    rate: 0.10 },
        { min: 1200000, max: 1600000,    rate: 0.15 },
        { min: 1600000, max: 2000000,    rate: 0.20 },
        { min: 2000000, max: 2400000,    rate: 0.25 },
        { min: 2400000, max: 9999999999, rate: 0.30 },
      ],
    },
    oldRegime: {
      standardDeduction: 50000,
      rebate87ALimit: 500000,
      slabs: [
        { min: 0,       max: 250000,     rate: 0 },
        { min: 250000,  max: 500000,     rate: 0.05 },
        { min: 500000,  max: 1000000,    rate: 0.20 },
        { min: 1000000, max: 9999999999, rate: 0.30 },
      ],
      deductionCaps: {
        sec80C: 150000,
        sec80DSelf: 25000,
        sec80DParents: 25000,
        sec80DSeniorParents: 50000,
        sec80CCDNps: 50000,
        sec24BHomeLoan: 200000,
      },
    },
    surchargeBands: [
      { threshold: 50000000, rate: 0.37 },
      { threshold: 20000000, rate: 0.25 },
      { threshold: 10000000, rate: 0.15 },
      { threshold: 5000000,  rate: 0.10 },
    ],
  },
  '2026-27': {
    financialYear: '2026-27',
    caSignOffStatus: 'PENDING_CA_SIGNOFF',
    reviewedBy: null,
    reviewedAt: null,
    pf: {
      employeeRate: 0.12,
      employerPfRate: 0.0367,
      employerEpsRate: 0.0833,
      wageCeiling: 15000,
    },
    esi: {
      employeeRate: 0.0075,
      employerRate: 0.0325,
      grossWageCeiling: 21000,
    },
    educationCessRate: 0.04,
    newRegime: {
      standardDeduction: 75000,
      rebate87ALimit: 1200000,
      slabs: [
        { min: 0,       max: 400000,     rate: 0 },
        { min: 400000,  max: 800000,     rate: 0.05 },
        { min: 800000,  max: 1200000,    rate: 0.10 },
        { min: 1200000, max: 1600000,    rate: 0.15 },
        { min: 1600000, max: 2000000,    rate: 0.20 },
        { min: 2000000, max: 2400000,    rate: 0.25 },
        { min: 2400000, max: 9999999999, rate: 0.30 },
      ],
    },
    oldRegime: {
      standardDeduction: 50000,
      rebate87ALimit: 500000,
      slabs: [
        { min: 0,       max: 250000,     rate: 0 },
        { min: 250000,  max: 500000,     rate: 0.05 },
        { min: 500000,  max: 1000000,    rate: 0.20 },
        { min: 1000000, max: 9999999999, rate: 0.30 },
      ],
      deductionCaps: {
        sec80C: 150000,
        sec80DSelf: 25000,
        sec80DParents: 25000,
        sec80DSeniorParents: 50000,
        sec80CCDNps: 50000,
        sec24BHomeLoan: 200000,
      },
    },
    surchargeBands: [
      { threshold: 50000000, rate: 0.37 },
      { threshold: 20000000, rate: 0.25 },
      { threshold: 10000000, rate: 0.15 },
      { threshold: 5000000,  rate: 0.10 },
    ],
  },
};

const DEFAULT_FINANCIAL_YEAR = '2025-26';

function getFinancialYearFromMonth(year, month) {
  const fyStart = month >= 4 ? year : year - 1;
  return `${fyStart}-${String(fyStart + 1).slice(-2)}`;
}

function getStatutoryRules(financialYear = DEFAULT_FINANCIAL_YEAR) {
  const key = financialYear || DEFAULT_FINANCIAL_YEAR;
  if (STATUTORY_RULES[key]) {
    return STATUTORY_RULES[key];
  }
  const err = new Error(
    `Unsupported financial year '${key}'. Configured years: ${Object.keys(STATUTORY_RULES).join(', ')}`
  );
  err.statusCode = 400;
  throw err;
}

module.exports = {
  STATUTORY_RULES,
  DEFAULT_FINANCIAL_YEAR,
  getFinancialYearFromMonth,
  getStatutoryRules,
};
