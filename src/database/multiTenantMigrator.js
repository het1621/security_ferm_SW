const fs = require('fs');
const path = require('path');
const mysql = require('mysql2/promise');
const logger = require('../utils/logger');
const { initMasterDB, masterQuery, closeMasterPool } = require('./masterConnection');
const { runMigrations } = require('./migrationRunner');
const { assertValidDbName } = require('../tenancy/tenantContext');
const { closeAllPools } = require('../tenancy/tenantPoolManager');

/**
 * Returns privileged provisioning credentials strictly for CREATE DATABASE,
 * initial schema initialization, and DDL migrations.
 * Never falls back to TENANT_DB_USER so runtime tenant accounts remain DML-only.
 */
function getProvisionerDbCredentials(dbName = null) {
  const cfg = {
    host: process.env.PROVISIONER_DB_HOST || process.env.DB_HOST || '127.0.0.1',
    port: parseInt(process.env.PROVISIONER_DB_PORT || process.env.DB_PORT || '3306', 10),
    user: process.env.PROVISIONER_DB_USER || process.env.DB_USER,
    password:
      process.env.PROVISIONER_DB_PASSWORD !== undefined
        ? process.env.PROVISIONER_DB_PASSWORD
        : (process.env.DB_PASSWORD || ''),
    charset: 'utf8mb4',
    timezone: '+05:30',
  };
  if (dbName) {
    cfg.database = assertValidDbName(dbName);
  }
  return cfg;
}

function createProvisionerPool(dbName) {
  const cfg = getProvisionerDbCredentials(dbName);
  return mysql.createPool({
    ...cfg,
    waitForConnections: true,
    connectionLimit: 2,
    queueLimit: 0,
    connectTimeout: 10000,
    multipleStatements: false,
    dateStrings: true,
  });
}

async function recordTenantMigrationsFromDb(companyId, migrationPool) {
  const [rows] = await migrationPool.query(
    'SELECT filename, checksum, status, applied_at FROM schema_migrations ORDER BY filename ASC'
  );
  for (const row of rows) {
    await masterQuery(
      `INSERT INTO tenant_migrations (company_id, filename, checksum, status, error_message, applied_at)
       VALUES (?, ?, ?, ?, NULL, ?)
       ON DUPLICATE KEY UPDATE
         checksum = VALUES(checksum),
         status = VALUES(status),
         error_message = NULL,
         applied_at = VALUES(applied_at)`,
      [companyId, row.filename, row.checksum, row.status, row.applied_at]
    );
  }
}

async function ensureTenantSchema(company) {
  const safeDb = assertValidDbName(company.db_name);
  const cfg = getProvisionerDbCredentials();

  const schemaConn = await mysql.createConnection({
    ...cfg,
    multipleStatements: true,
  });
  try {
    await schemaConn.query(
      `CREATE DATABASE IF NOT EXISTS \`${safeDb}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`
    );
    await schemaConn.query(`USE \`${safeDb}\``);

    const [rows] = await schemaConn.query(
      "SELECT COUNT(*) AS cnt FROM information_schema.tables WHERE table_schema = ? AND table_name = 'users'",
      [safeDb]
    );
    if (Number(rows[0]?.cnt || 0) === 0) {
      const schemaPath = path.join(__dirname, 'schema.sql');
      const schemaSql = fs.readFileSync(schemaPath, 'utf8');
      await schemaConn.query(schemaSql);
      logger.info(`Initialized tenant base schema`, { company_id: company.id, db_name: safeDb });
    }
  } finally {
    await schemaConn.end();
  }
}

async function migrateTenant(company, { ensureBaseSchema = false } = {}) {
  const safeDb = assertValidDbName(company.db_name);
  if (ensureBaseSchema) {
    await ensureTenantSchema(company);
  }

  // Always execute schema migrations via the dedicated provisioner account,
  // never the DML-only TENANT_DB_USER runtime pool.
  const provisionerPool = createProvisionerPool(safeDb);
  const queryFn = async (sql, params = []) => {
    const [rows] = await provisionerPool.query(sql, params);
    if (Array.isArray(rows)) {
      return { rows, rowCount: rows.length, insertId: 0 };
    }
    return { rows: [], rowCount: rows?.affectedRows || 0, insertId: rows?.insertId || 0 };
  };

  try {
    const result = await runMigrations(provisionerPool, queryFn);
    await recordTenantMigrationsFromDb(company.id, provisionerPool);
    return { company_id: company.id, db_name: safeDb, status: 'ok', ...result };
  } catch (err) {
    try {
      await masterQuery(
        `INSERT INTO tenant_migrations (company_id, filename, checksum, status, error_message, applied_at)
         VALUES (?, '__runner__', REPEAT('0', 64), 'failed', ?, CURRENT_TIMESTAMP)
         ON DUPLICATE KEY UPDATE status = 'failed', error_message = VALUES(error_message), applied_at = CURRENT_TIMESTAMP`,
        [company.id, err.message.slice(0, 2000)]
      );
    } catch (_) {}
    throw err;
  } finally {
    await provisionerPool.end().catch(() => {});
  }
}

async function provisionTenantDatabase(company) {
  return migrateTenant(company, { ensureBaseSchema: true });
}

async function migrateAllTenants({ continueOnError = true, ensureBaseSchema = false } = {}) {
  await initMasterDB();
  const res = await masterQuery(
    "SELECT id, name, slug, subdomain, db_name, status, plan_id, region FROM companies WHERE status <> 'deleted' ORDER BY id ASC"
  );

  const results = [];
  let succeeded = 0;
  let failed = 0;

  for (const company of res.rows) {
    try {
      const outcome = await migrateTenant(company, { ensureBaseSchema });
      results.push(outcome);
      succeeded++;
    } catch (err) {
      failed++;
      results.push({
        company_id: company.id,
        db_name: company.db_name,
        status: 'failed',
        error: err.message,
      });
      logger.error('Tenant migration failed:', { company_id: company.id, db_name: company.db_name, message: err.message });
      if (!continueOnError) {
        throw err;
      }
    }
  }

  return { total: res.rows.length, succeeded, failed, results };
}

if (require.main === module) {
  require('dotenv').config();
  migrateAllTenants({ continueOnError: true, ensureBaseSchema: false })
    .then(async (summary) => {
      console.log(JSON.stringify(summary, null, 2));
      await closeAllPools();
      await closeMasterPool();
      process.exit(summary.failed > 0 ? 1 : 0);
    })
    .catch(async (err) => {
      console.error('Multi-tenant migration failed:', err.message);
      await closeAllPools();
      await closeMasterPool();
      process.exit(1);
    });
}

module.exports = {
  getProvisionerDbCredentials,
  createProvisionerPool,
  ensureTenantSchema,
  migrateTenant,
  provisionTenantDatabase,
  migrateAllTenants,
};
