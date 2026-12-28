const logger = require('../utils/logger');
const { masterQuery } = require('../database/masterConnection');
const { isMultiTenantEnabled, runWithTenant } = require('./tenantContext');
const { buildTenantContext } = require('./tenantPoolManager');

const activeJobLocks = new Set();

async function listActiveCompanies() {
  const res = await masterQuery(
    `SELECT id, name, slug, subdomain, db_name, status, plan_id, region
     FROM companies
     WHERE status IN ('trial', 'active')
     ORDER BY id ASC`
  );
  return res.rows;
}

/**
 * Execute a scheduled job across every active tenant database with per-tenant
 * overlap locking (in-process + MySQL advisory lock) and strict error isolation.
 */
async function runForEachActiveTenant(jobName, fn) {
  if (!isMultiTenantEnabled()) {
    return fn({
      companyId: null,
      companySlug: 'default',
      dbName: process.env.DB_NAME || 'security_firm_db',
    });
  }

  let companies = [];
  try {
    companies = await listActiveCompanies();
  } catch (err) {
    logger.error(`[JOB:${jobName}] Failed to fetch active companies:`, err.message);
    return { total: 0, succeeded: 0, failed: 1, skipped: 0 };
  }

  let succeeded = 0;
  let failed = 0;
  let skipped = 0;

  for (const company of companies) {
    const localKey = `${jobName}:${company.id}`;
    if (activeJobLocks.has(localKey)) {
      skipped++;
      logger.warn(`[JOB:${jobName}] Skipped overlapping run`, { company_id: company.id });
      continue;
    }

    activeJobLocks.add(localKey);
    let tenantCtx = null;
    let lockConn = null;
    let dbLockAcquired = false;
    const advisoryLockName = `sfjob_${jobName.slice(0, 32)}_${company.id}`;

    try {
      tenantCtx = await buildTenantContext(company);
      lockConn = await tenantCtx.pool.getConnection();
      const [lockRows] = await lockConn.query('SELECT GET_LOCK(?, 0) AS acquired', [advisoryLockName]);
      dbLockAcquired = Number(lockRows[0]?.acquired || 0) === 1;

      if (!dbLockAcquired) {
        skipped++;
        logger.info(`[JOB:${jobName}] Another instance holds lock`, { company_id: company.id });
        continue;
      }

      await runWithTenant(tenantCtx, () => fn(tenantCtx));
      succeeded++;
    } catch (err) {
      failed++;
      logger.error(`[JOB:${jobName}] Tenant execution failed`, {
        company_id: company.id,
        company_slug: company.slug,
        message: err.message,
      });
    } finally {
      if (lockConn) {
        if (dbLockAcquired) {
          try {
            await lockConn.query('SELECT RELEASE_LOCK(?)', [advisoryLockName]);
          } catch (_) {}
        }
        lockConn.release();
      }
      activeJobLocks.delete(localKey);
    }
  }

  return { total: companies.length, succeeded, failed, skipped };
}

module.exports = { runForEachActiveTenant };
