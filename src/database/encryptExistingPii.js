/**
 * Idempotent CLI script to encrypt legacy plaintext employee PII fields
 * (aadhar_number, pan_number, bank_account_number) and populate blind-index hashes.
 *
 * Run explicitly per database once DATA_ENCRYPTION_KEY is configured:
 *   node src/database/encryptExistingPii.js
 */
require('dotenv').config();
const { initDB, query, withTransaction, pool } = require('./connection');
const { isEncrypted, encryptField, computeBlindIndex } = require('../utils/fieldEncryption');

async function backfillEmployeePii() {
  const rowsRes = await query(
    `SELECT id, aadhar_number, pan_number, bank_account_number,
            aadhar_hash, pan_hash, bank_account_hash
     FROM employees
     WHERE is_erased = 0`
  );

  let updated = 0;
  let skipped = 0;

  await withTransaction(async (tx) => {
    for (const emp of rowsRes.rows) {
      const nextAadhar = emp.aadhar_number && !isEncrypted(emp.aadhar_number)
        ? encryptField(emp.aadhar_number)
        : emp.aadhar_number;
      const nextPan = emp.pan_number && !isEncrypted(emp.pan_number)
        ? encryptField(emp.pan_number)
        : emp.pan_number;
      const nextBank = emp.bank_account_number && !isEncrypted(emp.bank_account_number)
        ? encryptField(emp.bank_account_number)
        : emp.bank_account_number;

      const nextAadharHash = nextAadhar ? (emp.aadhar_hash || computeBlindIndex(nextAadhar)) : null;
      const nextPanHash = nextPan ? (emp.pan_hash || computeBlindIndex(nextPan)) : null;
      const nextBankHash = nextBank ? (emp.bank_account_hash || computeBlindIndex(nextBank)) : null;

      const changed =
        nextAadhar !== emp.aadhar_number ||
        nextPan !== emp.pan_number ||
        nextBank !== emp.bank_account_number ||
        nextAadharHash !== emp.aadhar_hash ||
        nextPanHash !== emp.pan_hash ||
        nextBankHash !== emp.bank_account_hash;

      if (!changed) {
        skipped++;
        continue;
      }

      await tx.query(
        `UPDATE employees
         SET aadhar_number = ?, pan_number = ?, bank_account_number = ?,
             aadhar_hash = ?, pan_hash = ?, bank_account_hash = ?,
             updated_at = CURRENT_TIMESTAMP
         WHERE id = ?`,
        [nextAadhar, nextPan, nextBank, nextAadharHash, nextPanHash, nextBankHash, emp.id]
      );
      updated++;
    }
  });

  return { scanned: rowsRes.rows.length, updated, skipped };
}

if (require.main === module) {
  initDB()
    .then(() => backfillEmployeePii())
    .then(async (summary) => {
      console.log(JSON.stringify(summary, null, 2));
      if (pool) await pool.end();
      process.exit(0);
    })
    .catch(async (err) => {
      console.error('PII backfill failed:', err.message);
      if (pool) await pool.end().catch(() => {});
      process.exit(1);
    });
}

module.exports = { backfillEmployeePii };
