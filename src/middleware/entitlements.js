const { isMultiTenantEnabled, getCurrentCompanyId } = require('../tenancy/tenantContext');
const { query, withTransaction, getActivePool } = require('../database/connection');
const { getTenantEntitlements } = require('../services/saas/billingService');

const BLOCKED_STATUSES = new Set(['suspended', 'halted', 'cancelled', 'expired', 'deleted']);

function makeQuotaError(statusCode, errorCode, message) {
  const err = new Error(message);
  err.statusCode = statusCode;
  err.errorCode = errorCode;
  return err;
}

async function checkQuotaWithin(executor, companyId, resource, countToAdd = 1) {
  const entitlements = await getTenantEntitlements(companyId);
  if (!entitlements) {
    throw makeQuotaError(404, 'SUBSCRIPTION_NOT_FOUND', 'Subscription record not found');
  }

  if (
    BLOCKED_STATUSES.has(entitlements.company_status) ||
    BLOCKED_STATUSES.has(entitlements.subscription_status)
  ) {
    throw makeQuotaError(
      402,
      'SUBSCRIPTION_INACTIVE',
      'Your subscription is inactive. Please renew billing to continue creating records.'
    );
  }

  const table = resource === 'users' ? 'users' : resource === 'employees' ? 'employees' : null;
  if (!table) {
    return entitlements;
  }
  const maxAllowed = resource === 'users' ? entitlements.max_users : entitlements.max_employees;
  const label = resource === 'users' ? 'User' : 'Employee';

  const cntRes = await executor(`SELECT COUNT(*) AS cnt FROM ${table} WHERE is_active = 1`);
  const current = Number(cntRes.rows[0]?.cnt || 0);
  if (current + countToAdd > maxAllowed) {
    const remaining = Math.max(0, maxAllowed - current);
    throw makeQuotaError(
      402,
      'PLAN_LIMIT_REACHED',
      countToAdd > 1
        ? `Import of ${countToAdd} ${resource} exceeds remaining quota (${remaining} left of ${maxAllowed}) on the ${entitlements.plan_name} plan. Please upgrade.`
        : `${label} limit reached (${current}/${maxAllowed}) on the ${entitlements.plan_name} plan. Please upgrade.`
    );
  }

  return entitlements;
}

/**
 * Fast-fail Express middleware pre-check for subscription status and quotas.
 * Combine with `withPlanQuotaLock()` around INSERTs to prevent concurrent races.
 */
function requirePlanLimit(resource) {
  return async (req, res, next) => {
    if (!isMultiTenantEnabled()) {
      return next();
    }
    try {
      const companyId = req.user?.companyId || getCurrentCompanyId();
      if (!companyId) {
        return res.status(401).json({ success: false, message: 'Workspace context required' });
      }
      await checkQuotaWithin(query, companyId, resource, 1);
      return next();
    } catch (err) {
      if (err.statusCode) {
        return res.status(err.statusCode).json({
          success: false,
          errorCode: err.errorCode || 'PLAN_LIMIT_ERROR',
          message: err.message,
        });
      }
      return res.status(500).json({ success: false, message: 'Failed to verify plan entitlement' });
    }
  };
}

/**
 * Serializes quota check + insert(s) + commit per tenant and resource using a MySQL
 * advisory lock held UNTIL AFTER COMMIT so concurrent requests always observe the
 * committed row count and cannot race past plan caps.
 * Falls back cleanly to a plain transaction in single-tenant mode.
 */
async function withPlanQuotaLock(companyId, resource, countToAdd, fn) {
  if (!isMultiTenantEnabled()) {
    return withTransaction((tx) => fn(tx));
  }
  const effectiveCompanyId = Number(companyId || getCurrentCompanyId());
  if (!Number.isInteger(effectiveCompanyId) || effectiveCompanyId <= 0) {
    throw makeQuotaError(401, 'TENANT_REQUIRED', 'Workspace context required');
  }

  const lockName = `sf_quota_${effectiveCompanyId}_${resource}`.slice(0, 64);
  const pool = getActivePool();
  const conn = await pool.getConnection();
  let lockAcquired = false;

  const execOnConn = async (sql, params = []) => {
    const mapped = params.map((p) => {
      if (typeof p === 'boolean') return p ? 1 : 0;
      if (p instanceof Date) return p.toISOString().slice(0, 19).replace('T', ' ');
      if (p === undefined) return null;
      return p;
    });
    const [rows] = await conn.query(sql, mapped);
    if (Array.isArray(rows)) {
      return { rows, rowCount: rows.length, insertId: 0 };
    }
    return { rows: [], rowCount: rows?.affectedRows || 0, insertId: rows?.insertId || 0 };
  };

  try {
    const lockRes = await execOnConn('SELECT GET_LOCK(?, 10) AS acquired', [lockName]);
    lockAcquired = Number(lockRes.rows[0]?.acquired || 0) === 1;
    if (!lockAcquired) {
      throw makeQuotaError(409, 'QUOTA_CHECK_BUSY', 'Another record creation is in progress. Please retry.');
    }

    await conn.beginTransaction();
    try {
      const tx = { connection: conn, query: execOnConn };
      await checkQuotaWithin(execOnConn, effectiveCompanyId, resource, countToAdd);
      const result = await fn(tx);
      await conn.commit();
      return result;
    } catch (err) {
      try {
        await conn.rollback();
      } catch (_) {}
      throw err;
    }
  } finally {
    if (lockAcquired) {
      try {
        await conn.query('SELECT RELEASE_LOCK(?)', [lockName]);
      } catch (_) {}
    }
    conn.release();
  }
}

module.exports = { requirePlanLimit, withPlanQuotaLock, checkQuotaWithin };
