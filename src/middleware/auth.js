const jwt = require('jsonwebtoken');
const { query } = require('../database/connection');
const {
  isMultiTenantEnabled,
  getTenantContext,
  runWithTenant,
} = require('../tenancy/tenantContext');
const { getCompanyById, buildTenantContext } = require('../tenancy/tenantPoolManager');

function parsePermissions(raw) {
  if (Array.isArray(raw)) return raw;
  if (typeof raw !== 'string' || !raw.trim()) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch (_) {
    return [];
  }
}

async function verifyUserAndAttach(req, res, next, decoded, userId, activeTenant) {
  // Re-check live user state and token_version so deactivation, password resets,
  // and role/permission changes take effect immediately.
  const result = await query(
    'SELECT id, email, full_name, role, permissions, is_active, token_version FROM users WHERE id = ?',
    [userId]
  );
  if (result.rows.length === 0 || !result.rows[0].is_active) {
    return res.status(401).json({ success: false, message: 'Account is inactive or no longer exists' });
  }

  const dbUser = result.rows[0];
  const tokenVersion = decoded.tokenVersion ?? 0;
  const currentVersion = dbUser.token_version ?? 0;
  if (tokenVersion !== currentVersion) {
    return res.status(401).json({ success: false, message: 'Session invalidated, please login again' });
  }

  req.user = {
    userId: dbUser.id,
    email: dbUser.email,
    name: dbUser.full_name,
    role: dbUser.role,
    permissions: parsePermissions(dbUser.permissions),
    ...(activeTenant
      ? { companyId: activeTenant.companyId, companySlug: activeTenant.companySlug }
      : {}),
  };
  return next();
}

const authMiddleware = async (req, res, next) => {
  try {
    let token;
    if (req.cookies && req.cookies.token) {
      token = req.cookies.token;
    } else {
      const authHeader = req.headers.authorization;
      if (authHeader && authHeader.startsWith('Bearer ')) {
        token = authHeader.split(' ')[1];
      }
    }

    if (!token) {
      return res.status(401).json({ success: false, message: 'No authentication token provided' });
    }
    const decoded = jwt.verify(token, process.env.JWT_SECRET);
    const userId = decoded.userId || decoded.id;
    if (!userId) {
      return res.status(401).json({ success: false, message: 'Invalid authentication token' });
    }

    if (isMultiTenantEnabled()) {
      const tokenCompanyId = Number(decoded.companyId);
      if (!Number.isInteger(tokenCompanyId) || tokenCompanyId <= 0) {
        return res.status(401).json({ success: false, message: 'Token missing workspace scope' });
      }

      const hostTenant = req.tenant || getTenantContext();
      if (hostTenant && hostTenant.companyId) {
        if (Number(hostTenant.companyId) !== tokenCompanyId) {
          return res.status(403).json({
            success: false,
            errorCode: 'TENANT_MISMATCH',
            message: 'Token does not belong to this workspace',
          });
        }
        return await verifyUserAndAttach(req, res, next, decoded, userId, hostTenant);
      }

      // No subdomain resolved (e.g., central API host): resolve strictly from master registry
      // using the signed companyId claim (never a db_name from client or token).
      const company = await getCompanyById(tokenCompanyId);
      if (!company) {
        return res.status(401).json({ success: false, message: 'Workspace no longer exists' });
      }
      const tenantCtx = await buildTenantContext(company);
      req.tenant = tenantCtx;
      return await runWithTenant(tenantCtx, () =>
        verifyUserAndAttach(req, res, next, decoded, userId, tenantCtx)
      );
    }

    return await verifyUserAndAttach(req, res, next, decoded, userId, null);
  } catch (error) {
    if (error.statusCode) {
      return res.status(error.statusCode).json({
        success: false,
        errorCode: error.errorCode || 'TENANT_ERROR',
        message: error.message,
      });
    }
    if (error.name === 'TokenExpiredError') {
      return res.status(401).json({ success: false, message: 'Token expired, please login again' });
    }
    if (error.name === 'JsonWebTokenError' || error.name === 'NotBeforeError') {
      return res.status(401).json({ success: false, message: 'Invalid authentication token' });
    }
    return res.status(500).json({ success: false, message: 'Authentication check failed' });
  }
};

const requireRole = (...roles) => {
  return (req, res, next) => {
    if (!req.user || !roles.includes(req.user.role)) {
      return res.status(403).json({
        success: false,
        message: `Access denied. Required roles: ${roles.join(', ')}`
      });
    }
    next();
  };
};

const requirePermission = (...perms) => {
  return (req, res, next) => {
    if (req.user && req.user.role === 'admin') {
      return next();
    }

    const userPerms = req.user?.permissions || [];
    const hasPerm = perms.some(p => userPerms.includes(p));

    if (!req.user || !hasPerm) {
      return res.status(403).json({
        success: false,
        message: `Access denied. Requires one of these permissions: ${perms.join(', ')}`
      });
    }
    next();
  };
};

module.exports = { authMiddleware, requireRole, requirePermission, parsePermissions };
