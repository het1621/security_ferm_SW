const Decimal = require('decimal.js');

const ALLOWED_TAX_TYPES = new Set(['none', 'cgst_sgst', 'igst']);
const DEFAULT_GST_RATE = 18;

function makeValidationError(message) {
  const err = new Error(message);
  err.statusCode = 400;
  return err;
}

function parseIsoDateStrict(value, fieldName) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    throw makeValidationError(`Invalid ${fieldName}. Expected YYYY-MM-DD.`);
  }
  const [y, m, d] = value.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (
    dt.getUTCFullYear() !== y ||
    dt.getUTCMonth() !== m - 1 ||
    dt.getUTCDate() !== d
  ) {
    throw makeValidationError(`Invalid calendar date for ${fieldName}: ${value}`);
  }
  return { y, m, d, utcMs: dt.getTime() };
}

function daysInUtcMonth(year, month1Based) {
  return new Date(Date.UTC(year, month1Based, 0)).getUTCDate();
}

function toMoney(dec) {
  return parseFloat(dec.toDecimalPlaces(2, Decimal.ROUND_HALF_UP).toString());
}

/**
 * Resolve canonical tax_type and tax_rate from possibly mixed inputs.
 * Never silently drops a non-zero tax_rate to tax_type='none'.
 */
function resolveTaxConfig({
  tax_type,
  tax_rate,
  client_state_code,
  org_state_code,
} = {}) {
  const hasExplicitRate = tax_rate !== undefined && tax_rate !== null && tax_rate !== '';
  const parsedRate = hasExplicitRate ? Number(tax_rate) : undefined;
  if (hasExplicitRate && (!Number.isFinite(parsedRate) || parsedRate < 0 || parsedRate > 100)) {
    throw makeValidationError('tax_rate must be a number between 0 and 100.');
  }

  let normalizedType = typeof tax_type === 'string' ? tax_type.trim().toLowerCase() : '';
  if (normalizedType === 'gst_18' || normalizedType === 'gst') {
    normalizedType = 'cgst_sgst';
  }

  if (!normalizedType) {
    if (parsedRate && parsedRate > 0) {
      if (client_state_code && org_state_code && String(client_state_code) !== String(org_state_code)) {
        normalizedType = 'igst';
      } else {
        normalizedType = 'cgst_sgst';
      }
    } else {
      normalizedType = 'none';
    }
  }

  if (!ALLOWED_TAX_TYPES.has(normalizedType)) {
    throw makeValidationError(`Invalid tax_type '${normalizedType}'. Allowed: none, cgst_sgst, igst.`);
  }

  const effectiveRate =
    normalizedType === 'none'
      ? 0
      : parsedRate !== undefined && parsedRate > 0
        ? parsedRate
        : DEFAULT_GST_RATE;

  return { tax_type: normalizedType, tax_rate: effectiveRate };
}

/**
 * Calendar-day month-by-month proration so ranges crossing month boundaries
 * (e.g., Jan 31 -> Feb 28 or Feb 28 -> Mar 31) divide each slice by its own month length.
 */
function calculateProratedSubtotal(monthlyRate, startStr, endStr) {
  const rateDec = new Decimal(monthlyRate || 0);
  if (rateDec.lessThanOrEqualTo(0)) {
    throw makeValidationError('monthly_rate must be greater than 0.');
  }

  const start = parseIsoDateStrict(startStr, 'billing_period_start');
  const end = parseIsoDateStrict(endStr, 'billing_period_end');
  if (start.utcMs > end.utcMs) {
    throw makeValidationError('billing_period_start must be on or before billing_period_end.');
  }

  let curYear = start.y;
  let curMonth = start.m;
  let curDay = start.d;
  let totalDays = 0;
  let subtotal = new Decimal(0);
  const slices = [];

  while (curYear < end.y || (curYear === end.y && curMonth <= end.m)) {
    const dim = daysInUtcMonth(curYear, curMonth);
    const sliceStartDay = curDay;
    const sliceEndDay = curYear === end.y && curMonth === end.m ? end.d : dim;
    const sliceDays = sliceEndDay - sliceStartDay + 1;
    const sliceAmount = rateDec.times(sliceDays).dividedBy(dim);

    subtotal = subtotal.plus(sliceAmount);
    totalDays += sliceDays;
    slices.push({
      month: `${curYear}-${String(curMonth).padStart(2, '0')}`,
      days_billed: sliceDays,
      days_in_month: dim,
      amount: toMoney(sliceAmount),
    });

    curDay = 1;
    if (curMonth === 12) {
      curYear++;
      curMonth = 1;
    } else {
      curMonth++;
    }
  }

  return {
    daysInPeriod: totalDays,
    slices,
    amount_subtotal: subtotal.toDecimalPlaces(2, Decimal.ROUND_HALF_UP),
  };
}

function calculateTaxAndTotals({
  subtotal,
  discount_amount = 0,
  tax_type,
  tax_rate,
  is_rcm_applicable = false,
  client_state_code,
  org_state_code,
}) {
  const subtotalDec = new Decimal(subtotal || 0).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
  const discountDec = new Decimal(discount_amount || 0).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);

  if (discountDec.lessThan(0)) {
    throw makeValidationError('discount_amount cannot be negative.');
  }
  if (discountDec.greaterThan(subtotalDec)) {
    throw makeValidationError('discount_amount cannot exceed subtotal.');
  }

  const taxableDec = subtotalDec.minus(discountDec).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
  const taxCfg = resolveTaxConfig({ tax_type, tax_rate, client_state_code, org_state_code });

  let cgstDec = new Decimal(0);
  let sgstDec = new Decimal(0);
  let igstDec = new Decimal(0);

  if (taxCfg.tax_type === 'cgst_sgst') {
    const halfRate = new Decimal(taxCfg.tax_rate).dividedBy(200);
    cgstDec = taxableDec.times(halfRate).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
    sgstDec = taxableDec.times(halfRate).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
  } else if (taxCfg.tax_type === 'igst') {
    const fullRate = new Decimal(taxCfg.tax_rate).dividedBy(100);
    igstDec = taxableDec.times(fullRate).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
  }

  const taxAmountDec = cgstDec.plus(sgstDec).plus(igstDec).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
  const totalWithTaxDec = taxableDec.plus(taxAmountDec).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
  const finalAmountDec = is_rcm_applicable ? taxableDec : totalWithTaxDec;

  return {
    amount_subtotal: toMoney(subtotalDec),
    discount_amount: toMoney(discountDec),
    taxable_amount: toMoney(taxableDec),
    tax_type: taxCfg.tax_type,
    tax_rate: taxCfg.tax_rate,
    cgst_amount: toMoney(cgstDec),
    sgst_amount: toMoney(sgstDec),
    igst_amount: toMoney(igstDec),
    tax_amount: toMoney(taxAmountDec),
    total_amount: toMoney(totalWithTaxDec),
    final_amount: toMoney(finalAmountDec),
    is_rcm_applicable: is_rcm_applicable ? 1 : 0,
  };
}

function calculateInvoiceAmounts(
  monthlyRate,
  billingPeriodStart,
  billingPeriodEnd,
  taxType = undefined,
  discountAmount = 0,
  isRcmApplicable = false,
  options = {}
) {
  const prorated = calculateProratedSubtotal(monthlyRate, billingPeriodStart, billingPeriodEnd);
  const totals = calculateTaxAndTotals({
    subtotal: prorated.amount_subtotal,
    discount_amount: discountAmount,
    tax_type: taxType,
    tax_rate: options.tax_rate,
    is_rcm_applicable: isRcmApplicable,
    client_state_code: options.client_state_code,
    org_state_code: options.org_state_code,
  });

  return {
    daysInPeriod: prorated.daysInPeriod,
    monthSlices: prorated.slices,
    ...totals,
  };
}

module.exports = {
  ALLOWED_TAX_TYPES,
  DEFAULT_GST_RATE,
  parseIsoDateStrict,
  resolveTaxConfig,
  calculateProratedSubtotal,
  calculateTaxAndTotals,
  calculateInvoiceAmounts,
};
