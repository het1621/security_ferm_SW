const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const logger = require('../utils/logger.js');

const MIGRATIONS_DIR = path.join(__dirname, 'migrations');

function computeChecksum(content) {
  return crypto.createHash('sha256').update(content).digest('hex');
}

function getMigrationFiles() {
  if (!fs.existsSync(MIGRATIONS_DIR)) {
    return [];
  }
  const files = fs.readdirSync(MIGRATIONS_DIR)
    .filter((f) => f.endsWith('.sql') || f.endsWith('.js'))
    .sort();

  const seenPrefixes = new Map();
  for (const filename of files) {
    const match = filename.match(/^(\d+)_/);
    if (!match) {
      throw new Error(`Migration filename '${filename}' must start with a numeric version prefix (e.g. 023_description.sql)`);
    }
    const prefix = match[1];
    if (seenPrefixes.has(prefix)) {
      throw new Error(`Duplicate migration version prefix '${prefix}': ${seenPrefixes.get(prefix)} and ${filename}`);
    }
    seenPrefixes.set(prefix, filename);
  }

  return files.map((filename) => {
    const fullPath = path.join(MIGRATIONS_DIR, filename);
    const content = fs.readFileSync(fullPath, 'utf8');
    return {
      filename,
      version: parseInt(filename.match(/^(\d+)_/)[1], 10),
      path: fullPath,
      content,
      checksum: computeChecksum(content),
    };
  });
}

async function ensureMigrationsTable(pool) {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      filename VARCHAR(255) PRIMARY KEY,
      checksum CHAR(64) NOT NULL,
      status ENUM('applied', 'failed') NOT NULL DEFAULT 'applied',
      applied_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
    )
  `);
}

function splitSqlStatements(sql) {
  const noComments = sql
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/--.*$/gm, '');
  return noComments
    .split(';')
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
}

/**
 * Run all pending native MySQL migrations sequentially with checksum verification.
 * Fails closed on missing tables (no ignored errno 1146) or unexpected errors.
 */
async function runMigrations(pool, queryFn) {
  await ensureMigrationsTable(pool);

  const migrations = getMigrationFiles();
  if (migrations.length === 0) {
    logger.info('No migration files found.');
    return { applied: 0, skipped: 0 };
  }

  const [appliedRows] = await pool.query('SELECT filename, checksum, status FROM schema_migrations');
  const appliedMap = new Map(appliedRows.map((r) => [r.filename, r]));

  // Verify already-applied migrations have not been tampered with or edited after application
  for (const m of migrations) {
    const existing = appliedMap.get(m.filename);
    if (existing && existing.status === 'applied' && existing.checksum !== m.checksum) {
      throw new Error(
        `Migration checksum mismatch for '${m.filename}'. Expected ${existing.checksum}, got ${m.checksum}. Never edit applied migrations.`
      );
    }
  }

  const pending = migrations.filter((m) => {
    const existing = appliedMap.get(m.filename);
    return !existing || existing.status !== 'applied';
  });

  if (pending.length === 0) {
    logger.info('Database schema is up to date.');
    return { applied: 0, skipped: migrations.length };
  }

  logger.info(`Running ${pending.length} pending migration(s)...`);
  let appliedCount = 0;

  for (const migration of pending) {
    logger.info(`Applying migration ${migration.filename}...`);
    const conn = await pool.getConnection();

    try {
      await conn.beginTransaction();

      if (migration.filename.endsWith('.js')) {
        const mod = require(migration.path);
        const runner = typeof mod === 'function' ? mod : mod?.up;
        if (typeof runner !== 'function') {
          throw new Error(`JS migration '${migration.filename}' must export a function or { up }`);
        }
        await runner(conn, queryFn);
      } else {
        const statements = splitSqlStatements(migration.content);
        for (const stmt of statements) {
          try {
            await conn.query(stmt);
          } catch (stmtErr) {
            // Only idempotent schema-already-exists errors are tolerated; missing tables (1146) fail closed.
            const idempotentErrnos = [
              1050, // Table already exists
              1060, // Duplicate column name
              1061, // Duplicate key name
              1091, // Can't DROP nonexistent column/key
            ];
            if (idempotentErrnos.includes(stmtErr.errno)) {
              logger.warn(`Skipped idempotent statement in ${migration.filename}: ${stmtErr.message.slice(0, 100)}`);
            } else {
              throw stmtErr;
            }
          }
        }
      }

      await conn.query(
        `INSERT INTO schema_migrations (filename, checksum, status, applied_at)
         VALUES (?, ?, 'applied', CURRENT_TIMESTAMP)
         ON DUPLICATE KEY UPDATE checksum = VALUES(checksum), status = 'applied', applied_at = CURRENT_TIMESTAMP`,
        [migration.filename, migration.checksum]
      );

      await conn.commit();
      appliedCount++;
      logger.info(`Migration ${migration.filename} applied successfully.`);
    } catch (err) {
      try { await conn.rollback(); } catch (_) {}
      try {
        await pool.query(
          `INSERT INTO schema_migrations (filename, checksum, status, applied_at)
           VALUES (?, ?, 'failed', CURRENT_TIMESTAMP)
           ON DUPLICATE KEY UPDATE checksum = VALUES(checksum), status = 'failed', applied_at = CURRENT_TIMESTAMP`,
          [migration.filename, migration.checksum]
        );
      } catch (_) {}
      logger.error(`Migration failed: ${migration.filename} — ${err.message}`);
      throw new Error(`Migration '${migration.filename}' failed: ${err.message}`);
    } finally {
      conn.release();
    }
  }

  logger.info(`Applied ${appliedCount} migration(s).`);
  return { applied: appliedCount, skipped: migrations.length - appliedCount };
}

module.exports = {
  runMigrations,
  getMigrationFiles,
  computeChecksum,
  splitSqlStatements,
  ensureMigrationsTable,
};

// CLI execution must run after exports so connection.js does not hit an uninitialized circular import.
if (require.main === module) {
  require('dotenv').config();
  const connection = require('./connection');
  const dbName = process.env.DB_NAME || 'security_firm_db';
  const dbHost = process.env.DB_HOST || '127.0.0.1';
  console.log(`Running migrations on mysql://${dbHost}/${dbName}...`);
  connection.initDB()
    .then(async () => {
      await connection.pool?.end();
      console.log('Migrations complete.');
      process.exit(0);
    })
    .catch(async (err) => {
      console.error('Migration failed:', err.message);
      await connection.pool?.end().catch(() => {});
      process.exit(1);
    });
}
