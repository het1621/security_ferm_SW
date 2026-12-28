const Decimal = require('decimal.js');

function getFinancialYearInfo(dateInput = null) {
  let year;
  let month;
  if (typeof dateInput === 'string' && /^\d{4}-\d{2}-\d{2}/.test(dateInput)) {
    const parts = dateInput.slice(0, 10).split('-').map(Number);
    year = parts[0];
    month = parts[1];
  } else {
    const targetDate = dateInput ? new Date(dateInput) : new Date();
    year = targetDate.getUTCFullYear();
    month = targetDate.getUTCMonth() + 1;
  }

  const shortYear = String(year).slice(-2);
  const padMonth = String(month).padStart(2, '0');
  const fyStartYear = month < 4 ? year - 1 : year;
  const fyEndShort = String(fyStartYear + 1).slice(-2);

  return {
    financialYear: `${fyStartYear}-${fyEndShort}`,
    fyStartDate: `${fyStartYear}-04-01`,
    fyEndDate: `${fyStartYear + 1}-04-01`,
    prefix: `INV-${shortYear}${padMonth}-`,
  };
}

/**
 * Generates the next invoice number atomically inside an active transaction
 * using ON DUPLICATE KEY UPDATE so InnoDB acquires an X lock directly
 * (avoiding S-lock -> X-lock upgrade deadlocks under concurrent inserts).
 */
async function generateInvoiceNumberAtomic(tx, dateString = null) {
  const { financialYear, fyStartDate, fyEndDate, prefix } = getFinancialYearInfo(dateString);

  await tx.query(
    `INSERT INTO invoice_sequences (financial_year, last_number)
     VALUES (?, 0)
     ON DUPLICATE KEY UPDATE last_number = last_number`,
    [financialYear]
  );

  const seqRes = await tx.query(
    'SELECT last_number FROM invoice_sequences WHERE financial_year = ? FOR UPDATE',
    [financialYear]
  );
  let lastNumber = seqRes.rows.length > 0 ? Number(seqRes.rows[0].last_number) || 0 : 0;

  if (lastNumber === 0) {
    const legacyRes = await tx.query(
      `SELECT MAX(CAST(SUBSTRING_INDEX(invoice_number, '-', -1) AS UNSIGNED)) AS max_seq
       FROM invoices
       WHERE invoice_number LIKE 'INV-%'
         AND invoice_date >= ?
         AND invoice_date < ?`,
      [fyStartDate, fyEndDate]
    );
    const legacyMax = legacyRes.rows.length > 0 ? Number(legacyRes.rows[0].max_seq) || 0 : 0;
    lastNumber = Math.max(lastNumber, legacyMax);
  }

  const nextSequence = lastNumber + 1;
  await tx.query(
    'UPDATE invoice_sequences SET last_number = ? WHERE financial_year = ?',
    [nextSequence, financialYear]
  );

  return `${prefix}${String(nextSequence).padStart(4, '0')}`;
}

async function recordFinancialAudit(
  tx,
  { entityType, entityId, eventType, amount = 0, payload = null, actorId = null }
) {
  await tx.query(
    `INSERT INTO financial_audit_events (entity_type, entity_id, event_type, amount, payload_json, actor_id)
     VALUES (?, ?, ?, ?, ?, ?)`,
    [
      entityType,
      entityId,
      eventType,
      new Decimal(amount || 0).toDecimalPlaces(2, Decimal.ROUND_HALF_UP).toFixed(2),
      payload ? JSON.stringify(payload) : null,
      actorId,
    ]
  );
}

function addDaysIso(isoDate, days) {
  const [y, m, d] = isoDate.slice(0, 10).split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + days));
  return dt.toISOString().split('T')[0];
}

module.exports = {
  getFinancialYearInfo,
  generateInvoiceNumberAtomic,
  recordFinancialAudit,
  addDaysIso,
};
