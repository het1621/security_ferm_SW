const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const mysql = require('mysql2/promise');
const logger = require('../utils/logger.js');
const { runMigrations } = require('./migrationRunner');
const { getTenantContext, isMultiTenantEnabled } = require('../tenancy/tenantContext');

// Build config lazily so dotenv.config() and test env overrides take effect first.
function getPoolConfig() {
  return {
    host:                  process.env.DB_HOST     || '127.0.0.1',
    port:                  parseInt(process.env.DB_PORT || '3306', 10),
    user:                  process.env.DB_USER,
    password:              process.env.DB_PASSWORD,
    database:              process.env.DB_NAME     || 'security_firm_db',
    waitForConnections:    true,
    connectionLimit:       20,
    queueLimit:            0,
    connectTimeout:        10000,
    enableKeepAlive:       true,
    keepAliveInitialDelay: 0,
    timezone:              '+05:30',
    charset:               'utf8mb4',
    multipleStatements:    false,
    dateStrings:           true,
  };
}

let pool = null;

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

async function executeOn(executor, sql, params = []) {
  const start = Date.now();
  const mappedParams = normalizeParams(params);
  try {
    // Use query() rather than execute() when there are no bound params, or for DDL/LIMIT compatibility;
    // mysql2 safely escapes values with query(sql, params) when prepared statements reject JS ints in LIMIT.
    const [resultRows] = await executor.query(sql, mappedParams);
    const duration = Date.now() - start;
    if (duration > 1000) {
      logger.warn('Slow query detected:', { duration, query: sql.slice(0, 120) });
    }
    return formatResult(resultRows);
  } catch (err) {
    logger.error('Database query error:', { message: err.message, code: err.code, query: sql.slice(0, 160) });
    throw err;
  }
}

async function initPool() {
  if (pool) return true;
  const poolConfig = getPoolConfig();
  try {
    pool = mysql.createPool(poolConfig);

    pool.on('error', (err) => {
      logger.error('Unexpected MySQL pool error:', err.message);
    });

    const conn = await pool.getConnection();
    logger.info(`MySQL connected: ${poolConfig.host}:${poolConfig.port}/${poolConfig.database}`);
    conn.release();
    return true;
  } catch (err) {
    logger.error('MySQL connection failed:', err.message);
    throw err;
  }
}

function getActivePool() {
  const tenantCtx = getTenantContext();
  if (tenantCtx && tenantCtx.pool) {
    return tenantCtx.pool;
  }
  if (isMultiTenantEnabled()) {
    throw new Error('Tenant database context is required in multi-tenant mode');
  }
  if (!pool) {
    throw new Error('MySQL pool not initialized. Call initDB() first.');
  }
  return pool;
}

async function query(sql, params = []) {
  return executeOn(getActivePool(), sql, params);
}

// Runs callback against one pinned MySQL connection with automatic commit/rollback/release.
async function withTransaction(fn) {
  const activePool = getActivePool();
  const txId = crypto.randomBytes(6).toString('hex');
  const conn = await activePool.getConnection();
  try {
    await conn.beginTransaction();
    const tx = {
      id: txId,
      connection: conn,
      query: (sql, params = []) => executeOn(conn, sql, params),
    };
    const result = await fn(tx);
    await conn.commit();
    return result;
  } catch (err) {
    try {
      await conn.rollback();
    } catch (rollbackErr) {
      logger.error(`Transaction ${txId} rollback failed:`, rollbackErr.message);
    }
    logger.error(`Transaction ${txId} rolled back:`, err.message);
    throw err;
  } finally {
    conn.release();
  }
}

async function initDB() {
  const alreadyInitialized = !!pool;
  await initPool();
  if (alreadyInitialized) return;

  const poolConfig = getPoolConfig();
  try {
    const [rows] = await pool.query(
      "SELECT COUNT(*) AS cnt FROM information_schema.tables WHERE table_schema = ? AND table_name = 'users'",
      [poolConfig.database]
    );
    const tablesExist = Number(rows[0]?.cnt || 0) > 0;

    if (!tablesExist) {
      logger.info('MySQL database is empty. Initializing schema...');
      const schemaPath = path.join(__dirname, 'schema.sql');
      if (!fs.existsSync(schemaPath)) {
        throw new Error(`schema.sql not found at ${schemaPath}`);
      }
      const schemaSql = fs.readFileSync(schemaPath, 'utf8');
      const schemaConn = await mysql.createConnection({
        ...poolConfig,
        multipleStatements: true,
      });
      try {
        await schemaConn.query(schemaSql);
        logger.info('MySQL schema initialized successfully.');
      } finally {
        await schemaConn.end();
      }
    } else {
      logger.info('MySQL database schema already exists.');
    }

    await runMigrations(pool, query);
  } catch (err) {
    logger.error('DB init error:', err.message);
    throw err;
  }
}

const moduleExports = {
  query,
  withTransaction,
  initDB,
  getPoolConfig,
  getActivePool,
};

Object.defineProperty(moduleExports, 'pool', {
  get() {
    const tenantCtx = getTenantContext();
    return (tenantCtx && tenantCtx.pool) ? tenantCtx.pool : pool;
  },
  enumerable: true,
});

module.exports = moduleExports;
