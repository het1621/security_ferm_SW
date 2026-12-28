const { isMultiTenantEnabled, getCurrentCompanyId } = require('../tenancy/tenantContext');
const { query } = require('../database/connection');
const { getTenantEntitlements } = require('../services/saas/billingService');

const BLOCKED_STATUSES = new Set(['suspended', 'halted', 'cancelled', 'expired', 'deleted']);

/**
 * Enforces subscription status and plan quotas (users / employees) in SaaS mode.
 * No-op in single-tenant mode.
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

      const entitlements = await getTenantEntitlements(companyId);
      if (!entitlements) {
        return res.status(404).json({ success: false, message: 'Subscription record not found' });
      }

      if (
        BLOCKED_STATUSES.has(entitlements.company_status) ||
        BLOCKED_STATUSES.has(entitlements.subscription_status)
      ) {
        return res.status(402).json({
          success: false,
          errorCode: 'SUBSCRIPTION_INACTIVE',
          message: 'Your subscription is inactive. Please renew billing to continue creating records.',
        });
      }

      if (resource === 'users') {
        const cntRes = await query('SELECT COUNT(*) AS cnt FROM users WHERE is_active = 1');
        const current = Number(cntRes.rows[0]?.cnt || 0);
        if (current >= entitlements.max_users) {
          return res.status(402).json({
            success: false,
            errorCode: 'PLAN_LIMIT_REACHED',
            message: `User limit reached (${current}/${entitlements.max_users}) on the ${entitlements.plan_name} plan. Please upgrade.`,
          });
        }
      } else if (resource === 'employees') {
        const cntRes = await query('SELECT COUNT(*) AS cnt FROM employees WHERE is_active = 1');
        const current = Number(cntRes.rows[0]?.cnt || 0);
        if (current >= entitlements.max_employees) {
          return res.status(402).json({
            success: false,
            errorCode: 'PLAN_LIMIT_REACHED',
            message: `Employee limit reached (${current}/${entitlements.max_employees}) on the ${entitlements.plan_name} plan. Please upgrade.`,
          });
        }
      }

      return next();
    } catch (err) {
      return res.status(500).json({ success: false, message: 'Failed to verify plan entitlement' });
    }
  };
}

module.exports = { requirePlanLimit };
