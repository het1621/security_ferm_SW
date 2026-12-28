const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const zlib = require('zlib');
const { spawn } = require('child_process');
const { pipeline } = require('stream/promises');
const mysql = require('mysql2/promise');
const logger = require('../utils/logger');
const {
  getTenantContext,
  getCurrentCompanyId,
  isMultiTenantEnabled,
  assertValidDbName,
} = require('../tenancy/tenantContext');

const BASE_BACKUPS_DIR = path.resolve(process.env.BACKUPS_DIR || path.join(process.cwd(), 'backups'));
const MAGIC_HEADER = Buffer.from('SFBK1\n', 'ascii'); // Format: MAGIC + 4-byte BE header length + JSON header + ciphertext

function applyPosixMode(targetPath, mode) {
  if (process.platform === 'win32') return;
  try {
    fs.chmodSync(targetPath, mode);
  } catch (_) {}
}

function getBackupsDir(companyIdOverride = undefined) {
  const companyId = companyIdOverride !== undefined ? companyIdOverride : getCurrentCompanyId();
  let segment = 'default';
  if (companyId !== null && companyId !== undefined) {
    const id = Number(companyId);
    if (!Number.isInteger(id) || id <= 0) {
      throw new Error(`Invalid companyId for backup path: ${companyId}`);
    }
    segment = `company_${id}`;
  } else if (isMultiTenantEnabled()) {
    throw new Error('Tenant context is required to resolve tenant backup directory');
  }
  const dir = path.resolve(BASE_BACKUPS_DIR, segment);
  if (!dir.startsWith(BASE_BACKUPS_DIR + path.sep)) {
    throw new Error('Invalid resolved backup directory');
  }
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  }
  applyPosixMode(dir, 0o700);
  return dir;
}

function decodeMasterBackupKey(raw = process.env.BACKUP_ENCRYPTION_KEY) {
  if (!raw || typeof raw !== 'string') {
    throw new Error('BACKUP_ENCRYPTION_KEY must be configured (32-byte hex or base64)');
  }
  const trimmed = raw.trim();
  if (/^[0-9a-fA-F]{64}$/.test(trimmed)) return Buffer.from(trimmed, 'hex');
  const b64 = Buffer.from(trimmed, 'base64');
  if (b64.length === 32) return b64;
  throw new Error('BACKUP_ENCRYPTION_KEY must decode to exactly 32 bytes (64 hex chars or base64)');
}

function getBackupMasterKey() {
  return decodeMasterBackupKey(process.env.BACKUP_ENCRYPTION_KEY);
}

function findMySqlBinary(name) {
  const exe = process.platform === 'win32' ? `${name}.exe` : name;
  if (process.env.MYSQL_BIN_DIR) {
    const configured = path.join(process.env.MYSQL_BIN_DIR, exe);
    if (fs.existsSync(configured)) {
      return configured;
    }
  }
  const candidates = process.platform === 'win32'
    ? [
      `C:\\MySQL8\\bin\\${exe}`,
      `C:\\Program Files\\MySQL\\MySQL Server 8.4\\bin\\${exe}`,
      `C:\\Program Files\\MySQL\\MySQL Server 8.0\\bin\\${exe}`,
      `C:\\xampp\\mysql\\bin\\${exe}`,
    ]
    : [`/usr/bin/${name}`, `/usr/local/bin/${name}`];

  for (const bin of candidates) {
    if (fs.existsSync(bin)) {
      return bin;
    }
  }
  return name;
}

function escapeOptionValue(val) {
  return String(val ?? '').replace(/\\/g, '\\\\').replace(/"/g, '\\"');
}

function createDefaultsExtraFile({ host, port, user, password }) {
  const filePath = path.join(os.tmpdir(), `sf-my-${crypto.randomUUID()}.cnf`);
  const content = [
    '[client]',
    `host="${escapeOptionValue(host)}"`,
    `port=${parseInt(port, 10) || 3306}`,
    `user="${escapeOptionValue(user)}"`,
    `password="${escapeOptionValue(password)}"`,
    '',
  ].join('\n');
  fs.writeFileSync(filePath, content, { encoding: 'utf8', mode: 0o600 });
  return filePath;
}

function removeFileQuiet(filePath) {
  if (!filePath) return;
  try {
    if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
  } catch (_) { }
}

/**
 * Envelope-encrypts a gzipped Buffer or stream payload into a self-describing SFBK1 file.
 * Exported directly so unit tests can verify round-trip and tamper rejection without mysqldump.
 */
async function writeEnvelopeEncryptedFile(sourceStream, outputPath, metadata = {}, masterKeyOverride = null) {
  const masterKey = masterKeyOverride || getBackupMasterKey();
  const keyVersion = process.env.BACKUP_ENCRYPTION_KEY_VERSION || 'v1';

  // Generate per-backup DEK and wrap it with the externally managed master key (AES-256-GCM)
  const dek = crypto.randomBytes(32);
  const wrapIv = crypto.randomBytes(12);
  const wrapCipher = crypto.createCipheriv('aes-256-gcm', masterKey, wrapIv);
  const wrappedDek = Buffer.concat([wrapCipher.update(dek), wrapCipher.final()]);
  const wrapTag = wrapCipher.getAuthTag();

  const dataIv = crypto.randomBytes(12);
  const dataCipher = crypto.createCipheriv('aes-256-gcm', dek, dataIv);
  const gzip = zlib.createGzip({ level: 6 });

  const tmpCipherPath = `${outputPath}.part`;
  try {
    await pipeline(sourceStream, gzip, dataCipher, fs.createWriteStream(tmpCipherPath, { mode: 0o600 }));
    const dataTag = dataCipher.getAuthTag();

    const headerObj = {
      version: 1,
      key_version: keyVersion,
      algorithm: 'aes-256-gcm',
      compression: 'gzip',
      wrapped_dek: wrappedDek.toString('base64'),
      wrap_iv: wrapIv.toString('base64'),
      wrap_tag: wrapTag.toString('base64'),
      data_iv: dataIv.toString('base64'),
      data_tag: dataTag.toString('base64'),
      created_at: new Date().toISOString(),
      ...metadata,
    };
    const headerBuf = Buffer.from(JSON.stringify(headerObj), 'utf8');
    const lenBuf = Buffer.alloc(4);
    lenBuf.writeUInt32BE(headerBuf.length, 0);

    const finalOut = fs.createWriteStream(outputPath, { mode: 0o600 });
    await new Promise((resolve, reject) => {
      finalOut.on('error', reject);
      finalOut.on('finish', resolve);
      finalOut.write(MAGIC_HEADER);
      finalOut.write(lenBuf);
      finalOut.write(headerBuf);
      const reader = fs.createReadStream(tmpCipherPath);
      reader.on('error', reject);
      reader.pipe(finalOut);
    });

    return headerObj;
  } finally {
    dek.fill(0);
    removeFileQuiet(tmpCipherPath);
  }
}

function readEnvelopeHeader(encPath) {
  const fd = fs.openSync(encPath, 'r');
  try {
    const magic = Buffer.alloc(MAGIC_HEADER.length);
    fs.readSync(fd, magic, 0, magic.length, 0);
    if (!magic.equals(MAGIC_HEADER)) {
      throw new Error('Invalid backup archive header (not an SFBK1 encrypted backup)');
    }
    const lenBuf = Buffer.alloc(4);
    fs.readSync(fd, lenBuf, 0, 4, magic.length);
    const headerLen = lenBuf.readUInt32BE(0);
    if (headerLen <= 0 || headerLen > 64 * 1024) {
      throw new Error('Corrupted backup header length');
    }
    const headerBuf = Buffer.alloc(headerLen);
    fs.readSync(fd, headerBuf, 0, headerLen, magic.length + 4);
    const header = JSON.parse(headerBuf.toString('utf8'));
    const dataOffset = magic.length + 4 + headerLen;
    return { header, dataOffset };
  } finally {
    fs.closeSync(fd);
  }
}

/**
 * Streams, decrypts, verifies the full AES-256-GCM auth tag, and decompresses an SFBK1 archive
 * into a 0600 temporary SQL file with bounded RAM usage. Deletes the temp file on any error.
 */
async function decryptEnvelopeBackupToFile(encPath, outputSqlPath, masterKeyOverride = null) {
  const masterKey = masterKeyOverride || getBackupMasterKey();
  const { header, dataOffset } = readEnvelopeHeader(encPath);

  const unwrapDecipher = crypto.createDecipheriv(
    'aes-256-gcm',
    masterKey,
    Buffer.from(header.wrap_iv, 'base64')
  );
  unwrapDecipher.setAuthTag(Buffer.from(header.wrap_tag, 'base64'));
  const dek = Buffer.concat([
    unwrapDecipher.update(Buffer.from(header.wrapped_dek, 'base64')),
    unwrapDecipher.final(),
  ]);

  const dataDecipher = crypto.createDecipheriv(
    'aes-256-gcm',
    dek,
    Buffer.from(header.data_iv, 'base64')
  );
  dataDecipher.setAuthTag(Buffer.from(header.data_tag, 'base64'));
  dek.fill(0);

  const fileStream = fs.createReadStream(encPath, { start: dataOffset });
  const gunzip = zlib.createGunzip();
  const outStream = fs.createWriteStream(outputSqlPath, { mode: 0o600 });

  try {
    await pipeline(fileStream, dataDecipher, gunzip, outStream);
    applyPosixMode(outputSqlPath, 0o600);
    return { header, sqlPath: outputSqlPath };
  } catch (err) {
    removeFileQuiet(outputSqlPath);
    throw err;
  }
}

async function decryptEnvelopeBackupToStream(encPath, masterKeyOverride = null) {
  const tmpSqlPath = path.join(os.tmpdir(), `sf-dec-${crypto.randomUUID()}.sql`);
  try {
    const { header } = await decryptEnvelopeBackupToFile(encPath, tmpSqlPath, masterKeyOverride);
    const sqlBuffer = fs.readFileSync(tmpSqlPath);
    return { header, sqlBuffer };
  } finally {
    removeFileQuiet(tmpSqlPath);
  }
}

async function captureTableRowCounts({ host, port, user, password, database }) {
  const conn = await mysql.createConnection({ host, port: parseInt(port, 10) || 3306, user, password, database });
  try {
    const [tables] = await conn.query(
      'SELECT table_name AS tbl FROM information_schema.tables WHERE table_schema = ? AND table_type = \'BASE TABLE\' ORDER BY table_name',
      [database]
    );
    const counts = {};
    for (const row of tables) {
      const tbl = row.tbl || row.TABLE_NAME;
      const [cntRows] = await conn.query(`SELECT COUNT(*) AS cnt FROM \`${tbl}\``);
      counts[tbl] = Number(cntRows[0]?.cnt || 0);
    }
    return counts;
  } finally {
    await conn.end();
  }
}

/**
 * Streams mysqldump directly through gzip + AES-256-GCM envelope encryption.
 * Credentials are passed via a 0600 temporary --defaults-extra-file deleted in finally.
 * No plaintext SQL dump ever lands on disk.
 */
async function createBackup(options = {}) {
  const tenantCtx = getTenantContext();
  const companyId = options.companyId !== undefined ? options.companyId : (tenantCtx?.companyId ?? null);
  const backupsDir = getBackupsDir(companyId);

  const host = options.host || process.env.TENANT_DB_HOST || process.env.DB_HOST || '127.0.0.1';
  const port = options.port || process.env.TENANT_DB_PORT || process.env.DB_PORT || '3306';
  const user = options.user || process.env.TENANT_DB_USER || process.env.DB_USER;
  const password = options.password !== undefined
    ? options.password
    : (process.env.TENANT_DB_PASSWORD !== undefined
      ? process.env.TENANT_DB_PASSWORD
      : process.env.DB_PASSWORD || '');

  const rawDb = options.dbName || tenantCtx?.dbName || (isMultiTenantEnabled() ? null : (process.env.DB_NAME || 'security_firm_db'));
  if (!rawDb) {
    throw new Error('Tenant database name is required for backup');
  }
  const database = assertValidDbName(rawDb);

  const rowCounts = await captureTableRowCounts({ host, port, user, password, database });
  const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
  const backupFilename = `backup-${timestamp}.enc`;
  const backupPath = path.join(backupsDir, backupFilename);

  const cnfPath = createDefaultsExtraFile({ host, port, user, password });
  const mysqldumpBin = findMySqlBinary('mysqldump');

  try {
    const child = spawn(
      mysqldumpBin,
      [
        `--defaults-extra-file=${cnfPath}`,
        '--single-transaction',
        '--routines',
        '--triggers',
        '--add-drop-table',
        '--skip-comments',
        database,
      ],
      { stdio: ['ignore', 'pipe', 'pipe'] }
    );

    let stderr = '';
    child.stderr.on('data', (chunk) => {
      stderr += chunk.toString('utf8');
    });

    const exitPromise = new Promise((resolve, reject) => {
      child.on('error', reject);
      child.on('close', (code) => {
        if (code !== 0) {
          return reject(new Error(`mysqldump exited with code ${code}: ${stderr.trim()}`));
        }
        resolve();
      });
    });

    const encryptPromise = writeEnvelopeEncryptedFile(
      child.stdout,
      backupPath,
      {
        company_id: companyId,
        database,
        table_count: Object.keys(rowCounts).length,
        row_counts: rowCounts,
      },
      options.masterKey || null
    );

    await Promise.all([exitPromise, encryptPromise]);

    const stats = fs.statSync(backupPath);
    logger.info(`Encrypted backup created: ${backupFilename} (${stats.size} bytes)`, { company_id: companyId });
    cleanOldBackups(companyId);
    return backupPath;
  } catch (err) {
    removeFileQuiet(backupPath);
    throw err;
  } finally {
    removeFileQuiet(cnfPath);
  }
}

/**
 * Restores an SFBK1 encrypted backup into a target DB using bounded memory:
 * 1. Decrypt + gunzip to a 0600 temporary SQL file, verifying AES-GCM auth tag BEFORE any SQL runs.
 * 2. Stream the verified file into the mysql CLI via a 0600 --defaults-extra-file (no password in argv).
 * 3. Reconcile row counts table-by-table against the authenticated manifest.
 */
async function verifyAndRestoreBackup(encPath, options = {}) {
  const host = options.host || process.env.TENANT_DB_HOST || process.env.DB_HOST || '127.0.0.1';
  const port = options.port || process.env.TENANT_DB_PORT || process.env.DB_PORT || '3306';
  const user = options.user || process.env.TENANT_DB_USER || process.env.DB_USER;
  const password = options.password !== undefined
    ? options.password
    : (process.env.TENANT_DB_PASSWORD !== undefined
      ? process.env.TENANT_DB_PASSWORD
      : process.env.DB_PASSWORD || '');

  const targetDb = assertValidDbName(options.targetDb);
  if (!/_(restore|test|drill)$/i.test(targetDb) && !options.allowOverwrite) {
    throw new Error(`Refusing restore into '${targetDb}' without _restore/_test/_drill suffix or allowOverwrite=true`);
  }

  const tmpSqlPath = path.join(os.tmpdir(), `sf-restore-${crypto.randomUUID()}.sql`);
  let cnfPath = null;
  let admin = null;

  try {
    // Full AES-GCM verification happens before we create or touch the target database.
    const { header } = await decryptEnvelopeBackupToFile(encPath, tmpSqlPath, options.masterKey || null);

    admin = await mysql.createConnection({
      host,
      port: parseInt(port, 10) || 3306,
      user,
      password,
      multipleStatements: false,
      charset: 'utf8mb4',
    });

    await admin.query(`DROP DATABASE IF EXISTS \`${targetDb}\``);
    await admin.query(`CREATE DATABASE \`${targetDb}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`);
    await admin.end();
    admin = null;

    cnfPath = createDefaultsExtraFile({ host, port, user, password });
    const mysqlBin = findMySqlBinary('mysql');

    await new Promise((resolve, reject) => {
      const child = spawn(
        mysqlBin,
        [
          `--defaults-extra-file=${cnfPath}`,
          '--default-character-set=utf8mb4',
          targetDb,
        ],
        { stdio: ['pipe', 'ignore', 'pipe'] }
      );

      let stderr = '';
      child.stderr.on('data', (chunk) => {
        stderr += chunk.toString('utf8');
      });
      child.on('error', reject);
      child.on('close', (code) => {
        if (code !== 0) {
          return reject(new Error(`mysql restore exited with code ${code}: ${stderr.trim()}`));
        }
        resolve();
      });

      const reader = fs.createReadStream(tmpSqlPath);
      reader.on('error', (readErr) => {
        child.kill('SIGTERM');
        reject(readErr);
      });
      child.stdin.on('error', () => {});
      reader.pipe(child.stdin);
    });

    const restoredCounts = await captureTableRowCounts({ host, port, user, password, database: targetDb });
    const expectedCounts = header.row_counts || {};
    const mismatches = [];

    for (const [table, expected] of Object.entries(expectedCounts)) {
      const actual = restoredCounts[table];
      if (actual !== expected) {
        mismatches.push({ table, expected, actual: actual ?? null });
      }
    }

    return {
      ok: mismatches.length === 0,
      source_database: header.database,
      target_database: targetDb,
      created_at: header.created_at,
      tables_verified: Object.keys(expectedCounts).length,
      mismatches,
    };
  } finally {
    if (admin) {
      try { await admin.end(); } catch (_) {}
    }
    removeFileQuiet(cnfPath);
    removeFileQuiet(tmpSqlPath);
  }
}

function cleanOldBackups(companyIdOverride = undefined) {
  try {
    const backupsDir = getBackupsDir(companyIdOverride);
    const files = fs.readdirSync(backupsDir);
    const now = Date.now();
    const retentionDays = parseInt(process.env.BACKUP_RETENTION_DAYS || '30', 10);
    const maxAgeMs = retentionDays * 24 * 60 * 60 * 1000;
    let deletedCount = 0;

    for (const file of files) {
      if (file.startsWith('backup-') && (file.endsWith('.enc') || file.endsWith('.zip'))) {
        const filePath = path.join(backupsDir, file);
        const stats = fs.statSync(filePath);
        if (now - stats.mtimeMs > maxAgeMs) {
          fs.unlinkSync(filePath);
          deletedCount++;
        }
      }
    }

    if (deletedCount > 0) {
      logger.info(`Cleaned up ${deletedCount} old backup(s).`);
    }
  } catch (error) {
    logger.error('Error cleaning old backups:', error);
  }
}

async function getAvailableBackups(companyIdOverride = undefined) {
  try {
    const backupsDir = getBackupsDir(companyIdOverride);
    const files = await fs.promises.readdir(backupsDir);
    const backups = [];

    for (const f of files) {
      if (f.startsWith('backup-') && (f.endsWith('.enc') || f.endsWith('.zip'))) {
        const stats = await fs.promises.stat(path.join(backupsDir, f));
        backups.push({
          filename: f,
          encrypted: f.endsWith('.enc'),
          sizeBytes: stats.size,
          createdAt: stats.mtime,
        });
      }
    }

    return backups.sort((a, b) => b.createdAt - a.createdAt);
  } catch (error) {
    logger.error('Error listing backups:', error);
    return [];
  }
}

module.exports = {
  createBackup,
  cleanOldBackups,
  getAvailableBackups,
  getBackupsDir,
  BASE_BACKUPS_DIR,
  writeEnvelopeEncryptedFile,
  readEnvelopeHeader,
  decryptEnvelopeBackupToFile,
  decryptEnvelopeBackupToStream,
  verifyAndRestoreBackup,
  captureTableRowCounts,
};
