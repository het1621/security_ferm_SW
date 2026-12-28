/**
 * Automated Backup Restore & Reconciliation Drill (OPS-01).
 * Restores an encrypted .enc backup into a throwaway *_restore_drill database,
 * compares row counts table-by-table against the authenticated archive header,
 * and drops the throwaway database in finally.
 *
 * Usage:
 *   node src/services/backupRestoreDrill.js [--company-id=<id>] [--db-name=<name>] [--backup-path=<path>]
 *   node src/services/backupRestoreDrill.js path/to/backup.enc
 */
require('dotenv').config();
const fs = require('fs');
const path = require('path');
const mysql = require('mysql2/promise');
const { createBackup, verifyAndRestoreBackup, getBackupsDir } = require('./backupService');

function parseArgs(argv) {
  const opts = { companyId: null, sourceDb: null, backupPath: null };
  for (const arg of argv) {
    if (arg.startsWith('--company-id=')) {
      opts.companyId = parseInt(arg.split('=')[1], 10);
    } else if (arg.startsWith('--db-name=')) {
      opts.sourceDb = arg.slice('--db-name='.length).trim();
    } else if (arg.startsWith('--backup-path=')) {
      opts.backupPath = arg.slice('--backup-path='.length).trim();
    } else if (!arg.startsWith('--') && !opts.backupPath) {
      opts.backupPath = arg;
    }
  }
  return opts;
}

async function runRestoreDrill({ backupPath = null, sourceDb = null, companyId = null } = {}) {
  let effectiveDb = sourceDb;
  let effectiveCompanyId = companyId;

  if (effectiveCompanyId !== null && !effectiveDb) {
    const { initMasterDB, closeMasterPool } = require('../database/masterConnection');
    const { getCompanyById } = require('../tenancy/tenantPoolManager');
    await initMasterDB();
    try {
      const company = await getCompanyById(effectiveCompanyId);
      if (!company) {
        throw new Error(`Company ID ${effectiveCompanyId} not found in master registry`);
      }
      effectiveDb = company.db_name;
    } finally {
      await closeMasterPool();
    }
  }

  const host = process.env.PROVISIONER_DB_HOST || process.env.TENANT_DB_HOST || process.env.DB_HOST || '127.0.0.1';
  const port = parseInt(process.env.PROVISIONER_DB_PORT || process.env.TENANT_DB_PORT || process.env.DB_PORT || '3306', 10);
  const user = process.env.PROVISIONER_DB_USER || process.env.DB_USER;
  const password =
    process.env.PROVISIONER_DB_PASSWORD !== undefined
      ? process.env.PROVISIONER_DB_PASSWORD
      : (process.env.DB_PASSWORD || '');

  const backupHost = process.env.TENANT_DB_HOST || process.env.DB_HOST || '127.0.0.1';
  const backupPort = parseInt(process.env.TENANT_DB_PORT || process.env.DB_PORT || '3306', 10);
  const backupUser = process.env.TENANT_DB_USER || process.env.DB_USER;
  const backupPassword =
    process.env.TENANT_DB_PASSWORD !== undefined
      ? process.env.TENANT_DB_PASSWORD
      : (process.env.DB_PASSWORD || '');

  const targetDb = `sf_drill_${effectiveCompanyId || 'def'}_${Date.now()}_restore_drill`.slice(0, 62);

  let resolvedBackupPath = backupPath;
  if (resolvedBackupPath && !path.isAbsolute(resolvedBackupPath) && effectiveCompanyId !== null) {
    resolvedBackupPath = path.join(getBackupsDir(effectiveCompanyId), path.basename(resolvedBackupPath));
  }

  let createdTempBackup = null;
  if (!resolvedBackupPath) {
    const dbToBackup = effectiveDb || (effectiveCompanyId === null ? (process.env.DB_NAME || 'security_firm_db') : null);
    if (!dbToBackup) {
      throw new Error('Specify --db-name or --company-id when running a restore drill in multi-tenant mode');
    }
    createdTempBackup = await createBackup({
      dbName: dbToBackup,
      companyId: effectiveCompanyId,
      host: backupHost,
      port: backupPort,
      user: backupUser,
      password: backupPassword,
    });
    resolvedBackupPath = createdTempBackup;
  }

  try {
    const report = await verifyAndRestoreBackup(resolvedBackupPath, {
      host,
      port,
      user,
      password,
      targetDb,
    });
    return { ...report, company_id: effectiveCompanyId };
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
  const opts = parseArgs(process.argv.slice(2));
  runRestoreDrill(opts)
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
