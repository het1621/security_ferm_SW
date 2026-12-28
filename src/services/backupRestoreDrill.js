/**
 * Automated Backup Restore & Reconciliation Drill (OPS-01).
 * Restores an encrypted .enc backup into a throwaway *_restore_drill database,
 * compares row counts table-by-table against the authenticated archive header,
 * and drops the throwaway database in finally.
 *
 * Usage:
 *   node src/services/backupRestoreDrill.js [path/to/backup.enc]
 */
require('dotenv').config();
const fs = require('fs');
const mysql = require('mysql2/promise');
const { createBackup, verifyAndRestoreBackup } = require('./backupService');

async function runRestoreDrill({ backupPath = null, sourceDb = null } = {}) {
  const host = process.env.DB_HOST || '127.0.0.1';
  const port = parseInt(process.env.DB_PORT || '3306', 10);
  const user = process.env.DB_USER;
  const password = process.env.DB_PASSWORD || '';
  const targetDb = `sf_backup_drill_${Date.now()}_restore_drill`.slice(0, 62);

  let createdTempBackup = null;
  const encPath = backupPath || (createdTempBackup = await createBackup({
    dbName: sourceDb || process.env.DB_NAME || 'security_firm_db',
    companyId: null,
  }));

  try {
    const report = await verifyAndRestoreBackup(encPath, {
      host,
      port,
      user,
      password,
      targetDb,
    });
    return report;
  } finally {
    const admin = await mysql.createConnection({ host, port, user, password });
    try {
      await admin.query(`DROP DATABASE IF EXISTS \`${targetDb}\``);
    } finally {
      await admin.end();
    }
    if (createdTempBackup && fs.existsSync(createdTempBackup)) {
      fs.unlinkSync(createdTempBackup);
    }
  }
}

if (require.main === module) {
  const argPath = process.argv[2] || null;
  runRestoreDrill({ backupPath: argPath })
    .then((report) => {
      console.log(JSON.stringify(report, null, 2));
      process.exit(report.ok ? 0 : 1);
    })
    .catch((err) => {
      console.error('Restore drill failed:', err.message);
      process.exit(1);
    });
}

module.exports = { runRestoreDrill };
