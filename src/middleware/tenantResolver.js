const { isMultiTenantEnabled, normalizeSlug, runWithTenant } = require('../tenancy/tenantContext');
const {
  getCompanyBySlug,
  getCompanyByCustomDomain,
  buildTenantContext,
} = require('../tenancy/tenantPoolManager');
const logger = require('../utils/logger');

const RESERVED_SUBDOMAINS = new Set(['www', 'api', 'admin', 'app', 'static', 'cdn', 'mail', 'status']);

function normalizeHostname(hostname) {
  if (typeof hostname !== 'string') return '';
  return hostname.trim().toLowerCase().replace(/:\d+$/, '').replace(/\.$/, '');
}

function extractSubdomain(hostname, baseDomain) {
  const host = normalizeHostname(hostname);
  const base = normalizeHostname(baseDomain);
  if (!host || !base || host === base) return null;
  if (!host.endsWith(`.${base}`)) return null;

  const prefix = host.slice(0, -(base.length + 1));
  if (!prefix || prefix.includes('.')) return null;

  const slug = normalizeSlug(prefix);
  if (!slug || RESERVED_SUBDOMAINS.has(slug)) return null;
  return slug;
}

/**
 * Resolves tenant from validated subdomain (<slug>.<BASE_DOMAIN>) or verified custom domain.
 * Never trusts client-supplied x-tenant-id or db_name headers.
 * When host has no tenant label (e.g. central API/login domain), leaves req.tenant unset
 * so login/auth middleware can resolve via company_slug/email directory or JWT companyId.
 */
async function tenantResolverMiddleware(req, res, next) {
  if (!isMultiTenantEnabled()) {
    return next();
  }

  // Health checks and master-DB email verification tokens stay reachable without tenant lookup
  if (req.path === '/health' || req.path.startsWith('/api/saas/verify-email/')) {
    return next();
  }

  try {
    const baseDomain = process.env.BASE_DOMAIN || '';
    const hostname = normalizeHostname(req.hostname || req.headers.host || '');
    const subdomainSlug = baseDomain ? extractSubdomain(hostname, baseDomain) : null;

    let company = null;
    if (subdomainSlug) {
      company = await getCompanyBySlug(subdomainSlug);
      if (!company) {
        return res.status(404).json({
          success: false,
          errorCode: 'TENANT_NOT_FOUND',
          message: 'Workspace not found',
        });
      }
    } else if (hostname && hostname !== normalizeHostname(baseDomain) && hostname !== 'localhost' && hostname !== '127.0.0.1') {
      // Check verified custom domains only when hostname isn't the base domain or loopback
      company = await getCompanyByCustomDomain(hostname);
    }

    if (!company) {
      return next();
    }

    const tenantCtx = await buildTenantContext(company);
    req.tenant = tenantCtx;
    return runWithTenant(tenantCtx, () => next());
  } catch (err) {
    if (err.statusCode) {
      return res.status(err.statusCode).json({
        success: false,
        errorCode: err.errorCode || 'TENANT_ERROR',
        message: err.message,
      });
    }
    logger.error('Tenant resolution failed:', { host: req.hostname, message: err.message });
    return res.status(500).json({ success: false, message: 'Failed to resolve workspace' });
  }
}

module.exports = {
  RESERVED_SUBDOMAINS,
  extractSubdomain,
  tenantResolverMiddleware,
};
