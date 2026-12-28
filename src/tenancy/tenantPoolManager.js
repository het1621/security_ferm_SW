const mysql = require('mysql2/promise');
const logger = require('../utils/logger');
const { masterQuery } = require('../database/masterConnection');
const { assertValidDbName, normalizeSlug } = require('./tenantContext');

const DEFAULT_MAX_POOLS = 50;
const DEFAULT_POOL_CONN_LIMIT = 5;
const DEFAULT_META_TTL_MS = 30 * 1000;
const SERVABLE_STATUSES = new Set(['trial', 'active', 'past_due']);

// Map preserves insertion order for O(1) LRU eviction: oldest at front, newest at back.
const tenantPools = new Map();
const metaById = new Map();
const metaBySlug = new Map();
const metaByDomain = new Map();

function getMaxPools() {
  const parsed = parseInt(process.env.TENANT_POOL_MAX || '', 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : DEFAULT_MAX_POOLS;
}

function getTenantPoolConnLimit() {
  const parsed = parseInt(process.env.TENANT_POOL_CONN_LIMIT || '', 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : DEFAULT_POOL_CONN_LIMIT;
}

function getMetaTtlMs() {
  const parsed = parseInt(process.env.TENANT_META_TTL_MS || '', 10);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : DEFAULT_META_TTL_MS;
}

function getTenantDbCredentials(dbName) {
  const safeDb = assertValidDbName(dbName);
  return {
    host: process.env.TENANT_DB_HOST || process.env.DB_HOST || '127.0.0.1',
    port: parseInt(process.env.TENANT_DB_PORT || process.env.DB_PORT || '3306', 10),
    user: process.env.TENANT_DB_USER || process.env.DB_USER,
    password:
      process.env.TENANT_DB_PASSWORD !== undefined
        ? process.env.TENANT_DB_PASSWORD
        : process.env.DB_PASSWORD,
    database: safeDb,
    waitForConnections: true,
    connectionLimit: getTenantPoolConnLimit(),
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

function cacheCompanyMeta(company) {
  if (!company) return null;
  const entry = { data: company, expiresAt: Date.now() + getMetaTtlMs() };
  metaById.set(Number(company.id), entry);
  if (company.slug) metaBySlug.set(company.slug.toLowerCase(), entry);
  if (company.subdomain) metaBySlug.set(company.subdomain.toLowerCase(), entry);
  return company;
}

function readCacheEntry(map, key) {
  const entry = map.get(key);
  if (!entry) return null;
  if (entry.expiresAt <= Date.now()) {
    map.delete(key);
    return null;
  }
  return entry.data;
}

function invalidateTenantCache(companyId = null) {
  if (companyId === null) {
    metaById.clear();
    metaBySlug.clear();
    metaByDomain.clear();
    return;
  }
  const id = Number(companyId);
  const existing = metaById.get(id)?.data;
  metaById.delete(id);
  if (existing) {
    if (existing.slug) metaBySlug.delete(existing.slug.toLowerCase());
    if (existing.subdomain) metaBySlug.delete(existing.subdomain.toLowerCase());
  }
  for (const [domain, entry] of metaByDomain.entries()) {
    if (Number(entry.data?.id) === id) {
      metaByDomain.delete(domain);
    }
  }
}

async function getCompanyById(companyId) {
  const id = Number(companyId);
  if (!Number.isInteger(id) || id <= 0) return null;

  const cached = readCacheEntry(metaById, id);
  if (cached) return cached;

  const res = await masterQuery(
    'SELECT id, name, slug, subdomain, db_name, status, plan_id, region FROM companies WHERE id = ? LIMIT 1',
    [id]
  );
  if (res.rows.length === 0) return null;
  return cacheCompanyMeta(res.rows[0]);
}

async function getCompanyBySlug(rawSlug) {
  const slug = normalizeSlug(rawSlug);
  if (!slug) return null;

  const cached = readCacheEntry(metaBySlug, slug);
  if (cached) return cached;

  const res = await masterQuery(
    'SELECT id, name, slug, subdomain, db_name, status, plan_id, region FROM companies WHERE slug = ? OR subdomain = ? LIMIT 1',
    [slug, slug]
  );
  if (res.rows.length === 0) return null;
  return cacheCompanyMeta(res.rows[0]);
}

async function getCompanyByCustomDomain(rawDomain) {
  if (typeof rawDomain !== 'string') return null;
  const domain = rawDomain.trim().toLowerCase().replace(/:\d+$/, '');
  if (!domain) return null;

  const cached = readCacheEntry(metaByDomain, domain);
  if (cached) return cached;

  const res = await masterQuery(
    `SELECT c.id, c.name, c.slug, c.subdomain, c.db_name, c.status, c.plan_id, c.region
     FROM company_domains d
     JOIN companies c ON c.id = d.company_id
     WHERE d.domain = ? AND d.verified_at IS NOT NULL
     LIMIT 1`,
    [domain]
  );
  if (res.rows.length === 0) return null;
  const company = cacheCompanyMeta(res.rows[0]);
  metaByDomain.set(domain, { data: company, expiresAt: Date.now() + getMetaTtlMs() });
  return company;
}

async function lookupCompaniesByEmail(email) {
  if (typeof email !== 'string' || !email.trim()) return [];
  const cleanEmail = email.trim().toLowerCase();
  const res = await masterQuery(
    `SELECT c.id, c.name, c.slug, c.subdomain, c.db_name, c.status, c.plan_id, c.region
     FROM tenant_user_directory d
     JOIN companies c ON c.id = d.company_id
     WHERE d.email = ? AND d.is_active = 1 AND c.status IN ('trial', 'active', 'past_due')`,
    [cleanEmail]
  );
  return res.rows.map(cacheCompanyMeta);
}

async function getOrCreateTenantPool(company) {
  if (!company || !company.id || !company.db_name) {
    throw new Error('Valid company registry record is required to open a tenant pool');
  }
  const companyId = Number(company.id);
  const safeDbName = assertValidDbName(company.db_name);

  if (tenantPools.has(companyId)) {
    const existing = tenantPools.get(companyId);
    if (existing.dbName === safeDbName) {
      // Refresh LRU position
      tenantPools.delete(companyId);
      existing.lastUsedAt = Date.now();
      tenantPools.set(companyId, existing);
      return existing.pool;
    }
    // DB name changed in registry — close stale pool cleanly before recreating
    await evictTenantPool(companyId);
  }

  const maxPools = getMaxPools();
  while (tenantPools.size >= maxPools) {
    const oldestId = tenantPools.keys().next().value;
    await evictTenantPool(oldestId);
  }

  const cfg = getTenantDbCredentials(safeDbName);
  const newPool = mysql.createPool(cfg);
  newPool.on('error', (err) => {
    logger.error('Tenant MySQL pool error:', { company_id: companyId, db_name: safeDbName, message: err.message });
  });

  tenantPools.set(companyId, {
    companyId,
    dbName: safeDbName,
    pool: newPool,
    lastUsedAt: Date.now(),
  });

  return newPool;
}

async function buildTenantContext(company, { allowNonServable = false } = {}) {
  if (!company) return null;
  if (!allowNonServable && !SERVABLE_STATUSES.has(company.status)) {
    const err = new Error(`Workspace is currently ${company.status}`);
    err.statusCode = 403;
    err.errorCode = 'TENANT_UNAVAILABLE';
    throw err;
  }
  const pool = await getOrCreateTenantPool(company);
  return {
    companyId: Number(company.id),
    companySlug: company.slug,
    companyName: company.name,
    companyStatus: company.status,
    planId: company.plan_id,
    dbName: assertValidDbName(company.db_name),
    pool,
  };
}

async function evictTenantPool(companyId) {
  const id = Number(companyId);
  const entry = tenantPools.get(id);
  if (!entry) return;
  tenantPools.delete(id);
  try {
    await entry.pool.end();
  } catch (err) {
    logger.warn('Failed closing evicted tenant pool:', { company_id: id, message: err.message });
  }
}

async function closeAllPools() {
  const ids = Array.from(tenantPools.keys());
  await Promise.all(ids.map((id) => evictTenantPool(id)));
  invalidateTenantCache(null);
}

function getPoolStats() {
  return {
    activePools: tenantPools.size,
    maxPools: getMaxPools(),
    companyIds: Array.from(tenantPools.keys()),
  };
}

module.exports = {
  SERVABLE_STATUSES,
  getTenantDbCredentials,
  getCompanyById,
  getCompanyBySlug,
  getCompanyByCustomDomain,
  lookupCompaniesByEmail,
  getOrCreateTenantPool,
  buildTenantContext,
  evictTenantPool,
  invalidateTenantCache,
  closeAllPools,
  getPoolStats,
};
