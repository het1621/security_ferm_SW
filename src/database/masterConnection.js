const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const mysql = require('mysql2/promise');
const logger = require('../utils/logger');
const { assertValidDbName, isMultiTenantEnabled } = require('../tenancy/tenantContext');

let masterPool = null;

function getMasterPoolConfig() {
  const dbName = assertValidDbName(process.env.MASTER_DB_NAME || 'saas_master');
  return {
    host: process.env.MASTER_DB_HOST || process.env.DB_HOST || '127.0.0.1',
    port: parseInt(process.env.MASTER_DB_PORT || process.env.DB_PORT || '3306', 10),
    user: process.env.MASTER_DB_USER || process.env.DB_USER,
    password:
      process.env.MASTER_DB_PASSWORD !== undefined
        ? process.env.MASTER_DB_PASSWORD
        : process.env.DB_PASSWORD,
    database: dbName,
    waitForConnections: true,
    connectionLimit: parseInt(process.env.MASTER_DB_CONN_LIMIT || '10', 10),
    queueLimit: 0,
    connectTimeout: 10000,
    enableKeepAlive: true,
    keepAliveInitialDelay: 0,
    timezone: '+05:30',
    charset: 'utf8mb4',
    multipleStatements: false,
    dateStrings: true,
  };
}

function normalizeParams(params = []) {
  return params.map((p) => {
    if (typeof p === 'boolean') return p ? 1 : 0;
    if (p instanceof Date) return p.toISOString().slice(0, 19).replace('T', ' ');
    if (p === undefined) return null;
    return p;
  });
}

function formatResult(resultRows) {
  if (Array.isArray(resultRows)) {
    return { rows: resultRows, rowCount: resultRows.length, insertId: 0 };
  }
  if (resultRows && typeof resultRows === 'object') {
    return {
      rows: [],
      rowCount: resultRows.affectedRows || 0,
      insertId: resultRows.insertId || 0,
    };
  }
  return { rows: [], rowCount: 0, insertId: 0 };
}

async function executeOnMaster(executor, sql, params = []) {
  const [resultRows] = await executor.query(sql, normalizeParams(params));
  return formatResult(resultRows);
}

async function initMasterPool() {
  if (masterPool) return masterPool;
  const cfg = getMasterPoolConfig();
  masterPool = mysql.createPool(cfg);
  masterPool.on('error', (err) => {
    logger.error('Unexpected master MySQL pool error:', err.message);
  });
  const conn = await masterPool.getConnection();
  logger.info(`Master MySQL connected: ${cfg.host}:${cfg.port}/${cfg.database}`);
  conn.release();
  return masterPool;
}

const REQUIRED_MASTER_TABLES = [
  'companies',
  'company_domains',
  'platform_admins',
  'subscriptions',
  'billing_events',
  'tenant_migrations',
  'onboarding_tokens',
  'tenant_user_directory',
];

async function getMasterSchemaState(dbName) {
  const [tblRows] = await masterPool.query(
    `SELECT table_name AS tbl
     FROM information_schema.tables
     WHERE table_schema = ? AND table_name IN (?)`,
    [dbName, REQUIRED_MASTER_TABLES]
  );
  const existing = new Set(tblRows.map((r) => String(r.tbl || r.TABLE_NAME || '').toLowerCase()));
  const hasAllTables = REQUIRED_MASTER_TABLES.every((t) => existing.has(t));
  if (!hasAllTables) {
    return { hasCompanies: existing.has('companies'), isCurrent: false, needsStatusEnumUpgrade: existing.has('companies') };
  }

  const [colRows] = await masterPool.query(
    `SELECT COLUMN_TYPE AS colType
     FROM information_schema.columns
     WHERE table_schema = ? AND table_name = 'companies' AND column_name = 'status'`,
    [dbName]
  );
  const colType = String(colRows[0]?.colType || '');
  const needsStatusEnumUpgrade = Boolean(colType && !colType.includes("'pending_verification'"));
  return {
    hasCompanies: true,
    isCurrent: !needsStatusEnumUpgrade,
    needsStatusEnumUpgrade,
  };
}

function getMasterDdlConfig(runtimeCfg) {
  // Prefer dedicated provisioner credentials for DDL so MASTER_DB_USER can remain DML-only.
  if (process.env.PROVISIONER_DB_USER) {
    return {
      host: process.env.PROVISIONER_DB_HOST || runtimeCfg.host,
      port: parseInt(process.env.PROVISIONER_DB_PORT || String(runtimeCfg.port), 10),
      user: process.env.PROVISIONER_DB_USER,
      password:
        process.env.PROVISIONER_DB_PASSWORD !== undefined
          ? process.env.PROVISIONER_DB_PASSWORD
          : '',
      database: runtimeCfg.database,
      charset: 'utf8mb4',
      timezone: '+05:30',
      multipleStatements: true,
    };
  }
  return {
    ...runtimeCfg,
    multipleStatements: true,
  };
}

async function initMasterDB() {
  await initMasterPool();
  const cfg = getMasterPoolConfig();
  const state = await getMasterSchemaState(cfg.database);

  // Skip DDL completely when the schema is already current so DML-only MASTER_DB_USER works at runtime.
  if (state.isCurrent) {
    return masterPool;
  }

  const schemaPath = path.join(__dirname, 'masterSchema.sql');
  const schemaSql = fs.readFileSync(schemaPath, 'utf8');
  const schemaConn = await mysql.createConnection(getMasterDdlConfig(cfg));
  try {
    if (!state.hasCompanies) {
      logger.info(`Initializing master schema in ${cfg.database}...`);
    }
    await schemaConn.query(schemaSql);
    if (state.needsStatusEnumUpgrade) {
      await schemaConn.query(
        `ALTER TABLE companies
         MODIFY COLUMN status ENUM('provisioning', 'pending_verification', 'trial', 'active', 'past_due', 'suspended', 'deleted')
         NOT NULL DEFAULT 'provisioning'`
      );
    }
    if (!state.hasCompanies) {
      logger.info('Master schema initialized successfully.');
    }
  } finally {
    await schemaConn.end();
  }

  return masterPool;
}

async function masterQuery(sql, params = []) {
  if (!masterPool) {
    throw new Error('Master MySQL pool not initialized. Call initMasterDB() first.');
  }
  return executeOnMaster(masterPool, sql, params);
}

async function withMasterTransaction(fn) {
  if (!masterPool) {
    throw new Error('Master MySQL pool not initialized. Call initMasterDB() first.');
  }
  const txId = crypto.randomBytes(6).toString('hex');
  const conn = await masterPool.getConnection();
  try {
    await conn.beginTransaction();
    const tx = {
      id: txId,
      connection: conn,
      query: (sql, params = []) => executeOnMaster(conn, sql, params),
    };
    const result = await fn(tx);
    await conn.commit();
    return result;
  } catch (err) {
    try {
      await conn.rollback();
    } catch (_) {}
    logger.error(`Master transaction ${txId} rolled back:`, err.message);
    throw err;
  } finally {
    conn.release();
  }
}

async function syncUserDirectoryEntry(email, companyId, isActive = true) {
  if (!isMultiTenantEnabled() || !masterPool || !companyId || !email) return;
  const normalizedEmail = String(email).trim().toLowerCase();
  if (!normalizedEmail) return;
  await masterQuery(
    `INSERT INTO tenant_user_directory (email, company_id, is_active)
     VALUES (?, ?, ?)
     ON DUPLICATE KEY UPDATE is_active = ?, updated_at = CURRENT_TIMESTAMP`,
    [normalizedEmail, Number(companyId), isActive ? 1 : 0, isActive ? 1 : 0]
  );
}

async function updateUserDirectoryEmail(oldEmail, newEmail, companyId) {
  if (!isMultiTenantEnabled() || !masterPool || !companyId) return;
  const cleanOld = oldEmail ? String(oldEmail).trim().toLowerCase() : null;
  const cleanNew = newEmail ? String(newEmail).trim().toLowerCase() : null;
  if (cleanOld && cleanNew && cleanOld !== cleanNew) {
    await masterQuery(
      'DELETE FROM tenant_user_directory WHERE email = ? AND company_id = ?',
      [cleanOld, Number(companyId)]
    );
  }
  if (cleanNew) {
    await syncUserDirectoryEntry(cleanNew, companyId, true);
  }
}

async function closeMasterPool() {
  if (masterPool) {
    const closing = masterPool;
    masterPool = null;
    await closing.end();
    logger.info('Master MySQL pool closed.');
  }
}

const moduleExports = {
  getMasterPoolConfig,
  initMasterPool,
  initMasterDB,
  masterQuery,
  withMasterTransaction,
  syncUserDirectoryEntry,
  updateUserDirectoryEmail,
  closeMasterPool,
};

Object.defineProperty(moduleExports, 'masterPool', {
  get() {
    return masterPool;
  },
  enumerable: true,
});

module.exports = moduleExports;
