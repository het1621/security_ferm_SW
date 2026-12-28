const { AsyncLocalStorage } = require('node:async_hooks');

const tenantStorage = new AsyncLocalStorage();

// Only lowercase alphanumeric + underscores, starting with a letter, 3-63 chars.
const STRICT_DB_NAME_RE = /^[a-z][a-z0-9_]{2,62}$/;
const STRICT_SLUG_RE = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

function isMultiTenantEnabled() {
  return process.env.MULTI_TENANT === 'true';
}

function assertValidDbName(dbName) {
  if (typeof dbName !== 'string' || !STRICT_DB_NAME_RE.test(dbName)) {
    throw new Error(`Invalid tenant database name: '${dbName}'`);
  }
  return dbName;
}

function normalizeSlug(slug) {
  if (typeof slug !== 'string') return null;
  const clean = slug.trim().toLowerCase();
  if (!STRICT_SLUG_RE.test(clean)) return null;
  return clean;
}

function runWithContext(ctx, fn) {
  const current = tenantStorage.getStore() || {};
  return tenantStorage.run({ ...current, ...ctx }, fn);
}

function runWithTenant(tenantCtx, fn) {
  if (!tenantCtx || !tenantCtx.companyId || !tenantCtx.dbName || !tenantCtx.pool) {
    throw new Error('runWithTenant requires companyId, dbName, and pool');
  }
  const current = tenantStorage.getStore() || {};
  return tenantStorage.run(
    {
      ...current,
      companyId: Number(tenantCtx.companyId),
      companySlug: tenantCtx.companySlug || null,
      companyStatus: tenantCtx.companyStatus || 'active',
      planId: tenantCtx.planId || 'trial',
      dbName: assertValidDbName(tenantCtx.dbName),
      pool: tenantCtx.pool,
      requestId: tenantCtx.requestId || current.requestId || null,
    },
    fn
  );
}

function runWithRequest(meta, fn) {
  const current = tenantStorage.getStore() || {};
  return tenantStorage.run(
    {
      ...current,
      requestId: meta?.requestId || current.requestId || null,
    },
    fn
  );
}

function getTenantContext() {
  return tenantStorage.getStore() || null;
}

function requireTenantContext() {
  const ctx = tenantStorage.getStore();
  if (!ctx || !ctx.companyId || !ctx.pool) {
    throw new Error('Tenant context is required for this operation');
  }
  return ctx;
}

function getCurrentCompanyId() {
  const ctx = tenantStorage.getStore();
  return ctx && ctx.companyId ? Number(ctx.companyId) : null;
}

function getCurrentCompanySlug() {
  const ctx = tenantStorage.getStore();
  return ctx?.companySlug || null;
}

function getRequestId() {
  const ctx = tenantStorage.getStore();
  return ctx?.requestId || null;
}

module.exports = {
  STRICT_DB_NAME_RE,
  STRICT_SLUG_RE,
  isMultiTenantEnabled,
  assertValidDbName,
  normalizeSlug,
  runWithContext,
  runWithTenant,
  runWithRequest,
  getTenantContext,
  requireTenantContext,
  getCurrentCompanyId,
  getCurrentCompanySlug,
  getRequestId,
};
