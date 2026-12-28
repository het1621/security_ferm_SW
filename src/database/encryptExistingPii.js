/**
 * Resumable, batched, round-trip-verified CLI/module to encrypt legacy plaintext
 * employee PII fields (aadhar_number, pan_number, bank_account_number) and populate
 * blind-index hashes.
 *
 * Take and verify a database backup BEFORE running without --dry-run.
 *
 * Usage:
 *   node src/database/encryptExistingPii.js --dry-run
 *   node src/database/encryptExistingPii.js --backup-confirmed [--batch-size=100] [--reset] [--company-id=1]
 */
require('dotenv').config();
const { query, withTransaction } = require('./connection');
const {
  isEncrypted,
  encryptField,
  decryptField,
  computeBlindIndex,
} = require('../utils/fieldEncryption');

const JOB_NAME = 'employees_pii_v1';
const PII_FIELDS = [
  ['aadhar_number', 'aadhar_hash'],
  ['pan_number', 'pan_hash'],
  ['bank_account_number', 'bank_account_hash'],
];

async function ensureProgressTable() {
  await query(`
    CREATE TABLE IF NOT EXISTS pii_encryption_progress (
      job_name VARCHAR(64) PRIMARY KEY,
      last_employee_id INT NOT NULL DEFAULT 0,
      scanned_count INT NOT NULL DEFAULT 0,
      updated_count INT NOT NULL DEFAULT 0,
      skipped_count INT NOT NULL DEFAULT 0,
      verified_count INT NOT NULL DEFAULT 0,
      status ENUM('running', 'completed', 'failed') NOT NULL DEFAULT 'running',
      backup_confirmed TINYINT(1) NOT NULL DEFAULT 0,
      last_error TEXT NULL,
      updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
    )
  `);
}

async function getProgress(jobName = JOB_NAME) {
  const res = await query('SELECT * FROM pii_encryption_progress WHERE job_name = ? LIMIT 1', [jobName]);
  return res.rows[0] || null;
}

async function countRemainingPlaintext() {
  const res = await query(
    `SELECT COUNT(*) AS cnt
     FROM employees
     WHERE is_erased = 0
       AND (
         (aadhar_number IS NOT NULL AND TRIM(aadhar_number) <> '' AND aadhar_number NOT LIKE 'enc:%')
         OR (pan_number IS NOT NULL AND TRIM(pan_number) <> '' AND pan_number NOT LIKE 'enc:%')
         OR (bank_account_number IS NOT NULL AND TRIM(bank_account_number) <> '' AND bank_account_number NOT LIKE 'enc:%')
       )`
  );
  return Number(res.rows[0]?.cnt || 0);
}

function encryptAndVerifyField(rawValue, fieldName, employeeId) {
  if (rawValue === null || rawValue === undefined || String(rawValue).trim() === '') {
    return { value: rawValue, encrypted: false, changed: false, verified: false };
  }
  const str = String(rawValue);
  if (isEncrypted(str)) {
    // Verify existing ciphertext still decrypts cleanly with the active keyring.
    decryptField(str);
    return { value: str, encrypted: false, changed: false, verified: true };
  }

  const trimmed = str.trim();
  const cipher = encryptField(trimmed);
  const roundTrip = decryptField(cipher);
  if (roundTrip !== trimmed) {
    throw new Error(`Round-trip decryption verification failed for employee #${employeeId} field '${fieldName}'`);
  }
  return { value: cipher, encrypted: true, changed: true, verified: true };
}

async function backfillEmployeePii({
  batchSize = 100,
  dryRun = false,
  reset = false,
  backupConfirmed = false,
  maxBatches = null,
  jobName = JOB_NAME,
} = {}) {
  const safeBatchSize = Math.max(1, Math.min(500, parseInt(batchSize, 10) || 100));

  if (!dryRun && !backupConfirmed) {
    throw new Error('Refusing to mutate employee PII without backupConfirmed=true (--backup-confirmed). Take a verified backup first or pass --dry-run.');
  }

  if (!dryRun) {
    await ensureProgressTable();
    if (reset) {
      await query(
        `INSERT INTO pii_encryption_progress
           (job_name, last_employee_id, scanned_count, updated_count, skipped_count, verified_count, status, backup_confirmed, last_error)
         VALUES (?, 0, 0, 0, 0, 0, 'running', 1, NULL)
         ON DUPLICATE KEY UPDATE
           last_employee_id = 0,
           scanned_count = 0,
           updated_count = 0,
           skipped_count = 0,
           verified_count = 0,
           status = 'running',
           backup_confirmed = 1,
           last_error = NULL`,
        [jobName]
      );
    } else {
      await query(
        `INSERT INTO pii_encryption_progress
           (job_name, last_employee_id, status, backup_confirmed)
         VALUES (?, 0, 'running', 1)
         ON DUPLICATE KEY UPDATE
           status = 'running',
           backup_confirmed = 1,
           last_error = NULL`,
        [jobName]
      );
    }
  }

  const startProgress = !dryRun ? await getProgress(jobName) : null;
  let lastId = reset || !startProgress ? 0 : Number(startProgress.last_employee_id || 0);
  let totalScanned = reset || !startProgress ? 0 : Number(startProgress.scanned_count || 0);
  let totalUpdated = reset || !startProgress ? 0 : Number(startProgress.updated_count || 0);
  let totalSkipped = reset || !startProgress ? 0 : Number(startProgress.skipped_count || 0);
  let totalVerified = reset || !startProgress ? 0 : Number(startProgress.verified_count || 0);
  let batches = 0;
  let haltedEarly = false;

  try {
    while (true) {
      if (maxBatches !== null && batches >= maxBatches) {
        haltedEarly = true;
        break;
      }

      const batchRes = await query(
        `SELECT id, aadhar_number, pan_number, bank_account_number,
                aadhar_hash, pan_hash, bank_account_hash
         FROM employees
         WHERE is_erased = 0 AND id > ?
         ORDER BY id ASC
         LIMIT ?`,
        [lastId, safeBatchSize]
      );

      if (batchRes.rows.length === 0) {
        break;
      }

      batches++;
      let batchUpdated = 0;
      let batchSkipped = 0;
      let batchVerified = 0;
      const batchLastId = Number(batchRes.rows[batchRes.rows.length - 1].id);

      if (dryRun) {
        for (const emp of batchRes.rows) {
          let needsUpdate = false;
          for (const [valCol, hashCol] of PII_FIELDS) {
            const raw = emp[valCol];
            if (raw && String(raw).trim() !== '') {
              if (!isEncrypted(String(raw)) || !emp[hashCol]) {
                needsUpdate = true;
              }
            }
          }
          if (needsUpdate) batchUpdated++;
          else batchSkipped++;
        }
      } else {
        await withTransaction(async (tx) => {
          for (const emp of batchRes.rows) {
            const nextValues = {};
            const nextHashes = {};
            let rowChanged = false;

            for (const [valCol, hashCol] of PII_FIELDS) {
              const res = encryptAndVerifyField(emp[valCol], valCol, emp.id);
              nextValues[valCol] = res.value;
              if (res.verified) batchVerified++;
              if (res.changed) rowChanged = true;

              const expectedHash = res.value ? computeBlindIndex(res.value) : null;
              nextHashes[hashCol] = expectedHash;
              if (expectedHash !== (emp[hashCol] || null)) {
                rowChanged = true;
              }
            }

            if (rowChanged) {
              await tx.query(
                `UPDATE employees
                 SET aadhar_number = ?, pan_number = ?, bank_account_number = ?,
                     aadhar_hash = ?, pan_hash = ?, bank_account_hash = ?,
                     updated_at = CURRENT_TIMESTAMP
                 WHERE id = ?`,
                [
                  nextValues.aadhar_number,
                  nextValues.pan_number,
                  nextValues.bank_account_number,
                  nextHashes.aadhar_hash,
                  nextHashes.pan_hash,
                  nextHashes.bank_account_hash,
                  emp.id,
                ]
              );
              batchUpdated++;
            } else {
              batchSkipped++;
            }
          }

          await tx.query(
            `UPDATE pii_encryption_progress
             SET last_employee_id = ?,
                 scanned_count = ?,
                 updated_count = ?,
                 skipped_count = ?,
                 verified_count = ?,
                 status = 'running',
                 last_error = NULL
             WHERE job_name = ?`,
            [
              batchLastId,
              totalScanned + batchRes.rows.length,
              totalUpdated + batchUpdated,
              totalSkipped + batchSkipped,
              totalVerified + batchVerified,
              jobName,
            ]
          );
        });
      }

      lastId = batchLastId;
      totalScanned += batchRes.rows.length;
      totalUpdated += batchUpdated;
      totalSkipped += batchSkipped;
      totalVerified += batchVerified;
    }

    const plaintextRemaining = await countRemainingPlaintext();
    const finalStatus = haltedEarly
      ? 'running'
      : plaintextRemaining === 0
        ? 'completed'
        : 'failed';

    if (!dryRun) {
      await query(
        `UPDATE pii_encryption_progress
         SET status = ?, last_error = ?
         WHERE job_name = ?`,
        [
          finalStatus,
          !haltedEarly && plaintextRemaining > 0
            ? `${plaintextRemaining} employee row(s) still contain plaintext PII`
            : null,
          jobName,
        ]
      );
    }

    return {
      jobName,
      dryRun,
      status: dryRun ? 'dry_run' : finalStatus,
      batches,
      batchSize: safeBatchSize,
      lastEmployeeId: lastId,
      scanned: totalScanned,
      updated: totalUpdated,
      skipped: totalSkipped,
      verified: totalVerified,
      plaintextRemaining,
    };
  } catch (err) {
    if (!dryRun) {
      try {
        await query(
          `UPDATE pii_encryption_progress SET status = 'failed', last_error = ? WHERE job_name = ?`,
          [String(err.message || err).slice(0, 2000), jobName]
        );
      } catch (_) {}
    }
    throw err;
  }
}

function parseCliArgs(argv) {
  const opts = {
    dryRun: false,
    reset: false,
    backupConfirmed: false,
    batchSize: 100,
    companyId: null,
  };
  for (const arg of argv) {
    if (arg === '--dry-run') opts.dryRun = true;
    else if (arg === '--reset') opts.reset = true;
    else if (arg === '--backup-confirmed') opts.backupConfirmed = true;
    else if (arg.startsWith('--batch-size=')) opts.batchSize = parseInt(arg.split('=')[1], 10);
    else if (arg.startsWith('--company-id=')) opts.companyId = parseInt(arg.split('=')[1], 10);
  }
  return opts;
}

if (require.main === module) {
  const opts = parseCliArgs(process.argv.slice(2));
  const run = async () => {
    if (opts.companyId) {
      const { initMasterDB, closeMasterPool } = require('./masterConnection');
      const { getCompanyById, buildTenantContext, closeAllPools } = require('../tenancy/tenantPoolManager');
      const { runWithTenant } = require('../tenancy/tenantContext');
      await initMasterDB();
      try {
        const company = await getCompanyById(opts.companyId);
        if (!company) {
          throw new Error(`Company ID ${opts.companyId} not found`);
        }
        const tenantCtx = await buildTenantContext(company, { allowNonServable: true });
        return await runWithTenant(tenantCtx, () => backfillEmployeePii(opts));
      } finally {
        await closeAllPools();
        await closeMasterPool();
      }
    }

    const connection = require('./connection');
    await connection.initDB();
    try {
      return await backfillEmployeePii(opts);
    } finally {
      await connection.pool?.end().catch(() => {});
    }
  };

  run()
    .then((summary) => {
      console.log(JSON.stringify(summary, null, 2));
      process.exit(summary.status === 'failed' ? 1 : 0);
    })
    .catch((err) => {
      console.error('PII backfill failed:', err.message);
      process.exit(1);
    });
}

module.exports = {
  JOB_NAME,
  ensureProgressTable,
  getProgress,
  countRemainingPlaintext,
  backfillEmployeePii,
};
