const logger = require('../utils/logger.js');
const express = require('express');
const router = express.Router();
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const { query } = require('../database/connection');
const { authMiddleware, requireRole } = require('../middleware/auth');
const { issueCsrfCookie } = require('../middleware/csrf');
const { requirePlanLimit, withPlanQuotaLock } = require('../middleware/entitlements');
const crypto = require('crypto');
const { sendEmail } = require('../utils/email');
const rateLimit = require('express-rate-limit');
const { logError } = require('../utils/errorLogger');
const dbConnection = require('../database/connection');
const {
  isMultiTenantEnabled,
  getTenantContext,
  runWithTenant,
  normalizeSlug,
} = require('../tenancy/tenantContext');
const {
  getCompanyBySlug,
  lookupCompaniesByEmail,
  buildTenantContext,
} = require('../tenancy/tenantPoolManager');
const {
  syncUserDirectoryEntry,
  updateUserDirectoryEmail,
} = require('../database/masterConnection');

const isProduction = process.env.NODE_ENV === 'production';

async function resolveAuthTenant(req, { email = null, slug = null, requireMatch = true } = {}) {
  if (!isMultiTenantEnabled()) {
    return { tenant: null };
  }

  const hostTenant = req.tenant || getTenantContext();
  const explicitSlug = slug ? normalizeSlug(slug) : null;

  if (slug && !explicitSlug) {
    return { error: { status: 400, errorCode: 'INVALID_COMPANY_SLUG', message: 'Invalid workspace slug format' } };
  }

  if (hostTenant && hostTenant.companyId) {
    if (explicitSlug && hostTenant.companySlug !== explicitSlug && requireMatch) {
      return {
        error: {
          status: 403,
          errorCode: 'TENANT_MISMATCH',
          message: 'Workspace slug does not match this subdomain',
        },
      };
    }
    return { tenant: hostTenant };
  }

  if (explicitSlug) {
    const company = await getCompanyBySlug(explicitSlug);
    if (!company) {
      return {
        error: {
          status: 401,
          errorCode: ERROR_CODES.INVALID_CREDENTIALS,
          message: 'Invalid email or password',
        },
      };
    }
    try {
      const tenantCtx = await buildTenantContext(company);
      return { tenant: tenantCtx };
    } catch (err) {
      return {
        error: {
          status: err.statusCode || 403,
          errorCode: err.errorCode || 'TENANT_UNAVAILABLE',
          message: err.message,
        },
      };
    }
  }

  if (email) {
    const matches = await lookupCompaniesByEmail(email);
    if (matches.length === 0) {
      return {
        error: {
          status: 401,
          errorCode: ERROR_CODES.INVALID_CREDENTIALS,
          message: 'Invalid email or password',
        },
      };
    }
    if (matches.length > 1) {
      return {
        error: {
          status: 409,
          errorCode: 'COMPANY_SLUG_REQUIRED',
          message: 'Multiple workspaces match this email. Please provide your company workspace slug to sign in.',
        },
      };
    }
    try {
      const tenantCtx = await buildTenantContext(matches[0]);
      return { tenant: tenantCtx };
    } catch (err) {
      return {
        error: {
          status: err.statusCode || 403,
          errorCode: err.errorCode || 'TENANT_UNAVAILABLE',
          message: err.message,
        },
      };
    }
  }

  return {
    error: {
      status: 400,
      errorCode: 'COMPANY_SLUG_REQUIRED',
      message: 'Workspace subdomain or company_slug is required',
    },
  };
}

async function runMaybeWithTenant(tenantCtx, fn) {
  if (tenantCtx && tenantCtx.companyId) {
    return runWithTenant(tenantCtx, fn);
  }
  return fn();
}

function getCookieOptions(maxAge) {
  return {
    httpOnly: true,
    secure: isProduction,
    sameSite: 'strict',
    path: '/',
    maxAge,
  };
}

function clearAuthCookies(res) {
  const httpOnlyOpts = { httpOnly: true, secure: isProduction, sameSite: 'strict', path: '/' };
  res.clearCookie('token', httpOnlyOpts);
  res.clearCookie('refreshToken', httpOnlyOpts);
  res.clearCookie('tenantSlug', httpOnlyOpts);
  res.clearCookie('csrfToken', { httpOnly: false, secure: isProduction, sameSite: 'strict', path: '/' });
}

function buildPasswordResetUrl(tenantCtx, resetToken) {
  const baseDomain = (process.env.BASE_DOMAIN || '').trim().replace(/\/+$/, '');
  if (tenantCtx && baseDomain) {
    return `https://${tenantCtx.companySlug}.${baseDomain}/#/reset-password/${resetToken}`;
  }
  const frontendBase = (process.env.FRONTEND_URL || 'http://localhost:5173').trim().replace(/\/+$/, '');
  if (tenantCtx) {
    return `${frontendBase}/#/reset-password/${resetToken}?company=${encodeURIComponent(tenantCtx.companySlug)}`;
  }
  return `${frontendBase}/#/reset-password/${resetToken}`;
}

function isValidSetupNonce(req) {
  const expected = process.env.SETUP_INIT_NONCE;
  if (!expected) {
    return !isProduction;
  }
  const provided = req.headers['x-setup-nonce'] || req.body?.setup_nonce || '';
  if (typeof provided !== 'string' || !provided) return false;
  const expectedBuf = Buffer.from(expected, 'utf8');
  const providedBuf = Buffer.from(provided, 'utf8');
  if (expectedBuf.length !== providedBuf.length) return false;
  return crypto.timingSafeEqual(expectedBuf, providedBuf);
}

const setupLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 5,
  message: { success: false, message: 'Too many setup attempts, please try again later' },
  standardHeaders: true,
  legacyHeaders: false,
});

const ERROR_CODES = {
  // Auth errors
  INVALID_CREDENTIALS: 'INVALID_CREDENTIALS',
  USER_INACTIVE: 'USER_INACTIVE',
  USER_NOT_FOUND: 'USER_NOT_FOUND',
  
  // Validation errors
  MISSING_FIELDS: 'MISSING_FIELDS',
  INVALID_EMAIL_FORMAT: 'INVALID_EMAIL_FORMAT',
  PASSWORD_TOO_SHORT: 'PASSWORD_TOO_SHORT',
  
  // Rate limit
  TOO_MANY_ATTEMPTS: 'TOO_MANY_ATTEMPTS',
  
  // Server errors
  DATABASE_ERROR: 'DATABASE_ERROR',
  JWT_ERROR: 'JWT_ERROR',
  INTERNAL_SERVER_ERROR: 'INTERNAL_SERVER_ERROR',
  EMAIL_SEND_ERROR: 'EMAIL_SEND_ERROR'
};

const loginLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutes
  max: 15, // Limit each IP to 15 login requests per windowMs
  message: { success: false, message: 'Too many login attempts from this IP, please try again after 15 minutes' },
  standardHeaders: true,
  legacyHeaders: false,
});

// POST /api/auth/login
router.post('/login', loginLimiter, async (req, res) => {
  try {
    const { email, password, company_slug } = req.body;
    
    // Validation (reject non-string parameter pollution)
    if (typeof email !== 'string' || typeof password !== 'string' || !email.trim() || !password) {
      return res.status(400).json({
        success: false,
        errorCode: ERROR_CODES.MISSING_FIELDS,
        message: 'Email and password are required',
        details: {
          missingFields: [!email && 'email', !password && 'password'].filter(Boolean)
        }
      });
    }

    // Email format validation
    const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
    if (!emailRegex.test(email)) {
      return res.status(400).json({
        success: false,
        errorCode: ERROR_CODES.INVALID_EMAIL_FORMAT,
        message: 'Invalid email format',
        details: { email: email }
      });
    }

    const resolved = await resolveAuthTenant(req, {
      email: email.trim().toLowerCase(),
      slug: typeof company_slug === 'string' ? company_slug : null,
    });
    if (resolved.error) {
      return res.status(resolved.error.status).json({
        success: false,
        errorCode: resolved.error.errorCode,
        message: resolved.error.message,
      });
    }
    const tenantCtx = resolved.tenant;
    if (tenantCtx) req.tenant = tenantCtx;

    return await runMaybeWithTenant(tenantCtx, async () => {
      // Find user
      const result = await query('SELECT * FROM users WHERE email = ? AND is_active = 1', [email.toLowerCase()]);
      
      if (result.rows.length === 0) {
        logger.warn(`⚠️ Failed login attempt: Unknown user or inactive (${email}) from IP ${req.ip}`);
        return res.status(401).json({
          success: false,
          errorCode: ERROR_CODES.INVALID_CREDENTIALS,
          message: 'Invalid email or password',
          details: { attemptedEmail: email }
        });
      }

      const user = result.rows[0];
      
      // Verify password
      const isValidPassword = await bcrypt.compare(password, user.password_hash);
      if (!isValidPassword) {
        logger.warn(`⚠️ Failed login attempt: Invalid password for ${email} from IP ${req.ip}`);
        return res.status(401).json({
          success: false,
          errorCode: ERROR_CODES.INVALID_CREDENTIALS,
          message: 'Invalid email or password',
          details: { attemptedEmail: email }
        });
      }

      // Update last login
      await query('UPDATE users SET last_login = CURRENT_TIMESTAMP WHERE id = ?', [user.id]);

      const parsedPermissions = user.permissions ? JSON.parse(user.permissions) : [];

      // Create JWT token (default 8h) with live tokenVersion and tenant claim
      const jwtExpiry = process.env.JWT_EXPIRY || process.env.JWT_EXPIRES_IN || process.env.JWT_ACCESS_EXPIRY || '8h';
      const tokenPayload = {
        userId: user.id,
        email: user.email,
        role: user.role,
        name: user.full_name,
        permissions: parsedPermissions,
        tokenVersion: user.token_version ?? 0,
        ...(tenantCtx ? { companyId: tenantCtx.companyId, companySlug: tenantCtx.companySlug } : {}),
      };
      const token = jwt.sign(tokenPayload, process.env.JWT_SECRET, { expiresIn: jwtExpiry });

      // Create refresh token stored exclusively in an HttpOnly cookie
      const refreshToken = crypto.randomBytes(40).toString('hex');
      const refreshExpires = new Date();
      refreshExpires.setDate(refreshExpires.getDate() + 7);

      await query(
        'INSERT INTO refresh_tokens (user_id, token, expires_at, ip_address) VALUES (?, ?, ?, ?)',
        [user.id, refreshToken, refreshExpires, req.ip]
      );

      res.cookie('token', token, getCookieOptions(8 * 60 * 60 * 1000));
      res.cookie('refreshToken', refreshToken, getCookieOptions(7 * 24 * 60 * 60 * 1000));
      if (tenantCtx) {
        res.cookie('tenantSlug', tenantCtx.companySlug, getCookieOptions(7 * 24 * 60 * 60 * 1000));
      }
      issueCsrfCookie(res);

      logger.info(`Successful login: ${email} from IP ${req.ip}`);

      return res.json({
        success: true,
        message: 'Login successful',
        data: {
          user: {
            id: user.id,
            email: user.email,
            full_name: user.full_name,
            role: user.role,
            phone: user.phone,
            permissions: parsedPermissions,
            ...(tenantCtx ? { companyId: tenantCtx.companyId, companySlug: tenantCtx.companySlug } : {}),
          }
        }
      });
    });
  } catch (error) {
    // Specific error handling
    if (error.name === 'JsonWebTokenError') {
      logError(error, req, { feature: 'auth', severity: 'high' });
      return res.status(500).json({
        success: false,
        errorCode: ERROR_CODES.JWT_ERROR,
        message: 'Token generation failed',
        details: { error: error.message }
      });
    }

    if (error.code === 'ECONNREFUSED' || error.code === '3D000' || error.message?.includes('database')) {
      logError(error, req, { feature: 'auth', severity: 'critical' });
      return res.status(500).json({
        success: false,
        errorCode: ERROR_CODES.DATABASE_ERROR,
        message: 'Database connection error',
        details: { message: 'Could not connect to database' }
      });
    }

    // Generic server error
    logError(error, req, { feature: 'auth', severity: 'high' });
    logger.error('Login error:', error);
    res.status(500).json({
      success: false,
      errorCode: ERROR_CODES.INTERNAL_SERVER_ERROR,
      message: 'An internal server error occurred',
      details: { timestamp: new Date().toISOString() }
    });
  }
});

// POST /api/auth/logout
router.post('/logout', async (req, res) => {
  const refreshToken = req.cookies?.refreshToken || req.body?.refreshToken || req.headers['x-refresh-token'];
  if (refreshToken) {
    try {
      const resolved = await resolveAuthTenant(req, {
        slug: req.body?.company_slug || req.cookies?.tenantSlug || null,
      });
      if (!resolved.error) {
        await runMaybeWithTenant(resolved.tenant, async () => {
          await query('DELETE FROM refresh_tokens WHERE token = ?', [refreshToken]);
        });
      }
    } catch (err) {
      logger.error('Error deleting refresh token on logout:', err);
    }
  }
  clearAuthCookies(res);
  res.json({ success: true, message: 'Logged out successfully' });
});

// POST /api/auth/refresh
router.post('/refresh', async (req, res) => {
  try {
    const refreshToken = req.cookies?.refreshToken || req.body?.refreshToken || req.headers['x-refresh-token'];
    
    if (!refreshToken) {
      return res.status(401).json({
        success: false,
        errorCode: 'NO_REFRESH_TOKEN',
        message: 'Refresh token is required'
      });
    }

    const resolved = await resolveAuthTenant(req, {
      slug: req.body?.company_slug || req.cookies?.tenantSlug || null,
    });
    if (resolved.error) {
      return res.status(resolved.error.status).json({
        success: false,
        errorCode: resolved.error.errorCode,
        message: resolved.error.message,
      });
    }
    const tenantCtx = resolved.tenant;
    if (tenantCtx) req.tenant = tenantCtx;

    return await runMaybeWithTenant(tenantCtx, async () => {
      const result = await query(
        'SELECT * FROM refresh_tokens WHERE token = ? AND expires_at > CURRENT_TIMESTAMP',
        [refreshToken]
      );
      
      if (result.rows.length === 0) {
        return res.status(401).json({
          success: false,
          errorCode: 'INVALID_REFRESH_TOKEN',
          message: 'Refresh token is invalid or expired'
        });
      }

      const userId = result.rows[0].user_id;
      const userResult = await query(
        'SELECT * FROM users WHERE id = ? AND is_active = 1',
        [userId]
      );
      
      if (userResult.rows.length === 0) {
        return res.status(401).json({
          success: false,
          errorCode: ERROR_CODES.USER_INACTIVE,
          message: 'User is no longer active'
        });
      }

      const user = userResult.rows[0];
      const parsedPermissions = user.permissions ? JSON.parse(user.permissions) : [];

      const jwtExpiry = process.env.JWT_EXPIRY || process.env.JWT_EXPIRES_IN || process.env.JWT_ACCESS_EXPIRY || '8h';
      const token = jwt.sign(
        {
          userId: user.id,
          email: user.email,
          role: user.role,
          name: user.full_name,
          permissions: parsedPermissions,
          tokenVersion: user.token_version ?? 0,
          ...(tenantCtx ? { companyId: tenantCtx.companyId, companySlug: tenantCtx.companySlug } : {}),
        },
        process.env.JWT_SECRET,
        { expiresIn: jwtExpiry }
      );

      // Invalidate old refresh token (Token Rotation)
      await query('DELETE FROM refresh_tokens WHERE token = ?', [refreshToken]);

      // Issue new refresh token strictly via HttpOnly cookie
      const newRefreshToken = crypto.randomBytes(40).toString('hex');
      const newExpiry = new Date();
      newExpiry.setDate(newExpiry.getDate() + 7);
      await query(
        'INSERT INTO refresh_tokens (user_id, token, expires_at, ip_address) VALUES (?, ?, ?, ?)',
        [userId, newRefreshToken, newExpiry, req.ip]
      );

      res.cookie('token', token, getCookieOptions(8 * 60 * 60 * 1000));
      res.cookie('refreshToken', newRefreshToken, getCookieOptions(7 * 24 * 60 * 60 * 1000));
      if (tenantCtx) {
        res.cookie('tenantSlug', tenantCtx.companySlug, getCookieOptions(7 * 24 * 60 * 60 * 1000));
      }
      issueCsrfCookie(res);

      return res.json({ success: true, message: 'Token refreshed' });
    });
  } catch (err) {
    logError(err, req, { feature: 'auth' });
    logger.error('Refresh error:', err);
    res.status(500).json({
      success: false,
      errorCode: ERROR_CODES.INTERNAL_SERVER_ERROR,
      message: 'Token refresh failed'
    });
  }
});

// GET /api/auth/csrf-token
router.get('/csrf-token', (req, res) => {
  const csrfToken = req.cookies?.csrfToken || issueCsrfCookie(res);
  res.json({ success: true, data: { csrfToken } });
});

// GET /api/auth/me
router.get('/me', authMiddleware, async (req, res) => {
  try {
    const result = await query(
      'SELECT id, email, full_name, role, phone, last_login, created_at FROM users WHERE id = ?',
      [req.user.userId]
    );
    if (result.rows.length === 0) {
      return res.status(404).json({ success: false, message: 'User not found' });
    }
    if (req.cookies?.token && !req.cookies?.csrfToken) {
      issueCsrfCookie(res);
    }
    res.json({ success: true, data: result.rows[0] });
  } catch (error) {
    logError(error, typeof req !== 'undefined' ? req : {}, { feature: 'auth' });
    res.status(500).json({ success: false, message: 'Failed to fetch user' });
  }
});

// PUT /api/auth/update-profile
router.put('/update-profile', authMiddleware, async (req, res) => {
  try {
    const { email, full_name } = req.body;
    if (!email || !full_name) {
      return res.status(400).json({ success: false, message: 'Email and full name are required' });
    }

    const prevEmail = req.user.email;
    const result = await query(
      'UPDATE users SET email = ?, full_name = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?',
      [email.toLowerCase(), full_name, req.user.userId]
    );

    if (result.rowCount === 0) {
      return res.status(404).json({ success: false, message: 'User not found' });
    }

    if (req.user.companyId) {
      await updateUserDirectoryEmail(prevEmail, email.toLowerCase(), req.user.companyId);
    }

    const updated = await query('SELECT id, email, full_name, role, phone FROM users WHERE id = ?', [req.user.userId]);
    res.json({ success: true, message: 'Profile updated successfully', data: updated.rows[0] });
  } catch (error) {
    logError(error, typeof req !== 'undefined' ? req : {}, { feature: 'auth' });
    if (error.code === 'ER_DUP_ENTRY' || error.errno === 1062 || error.sqlState === '23000' || error.code === '23505' || error.code === 'SQLITE_CONSTRAINT_UNIQUE' || (error.message && (error.message.includes('Duplicate') || error.message.includes('UNIQUE')))) {
      return res.status(400).json({ success: false, message: 'Email already in use' });
    }
    logger.error('Update profile error:', error);
    res.status(500).json({ success: false, message: 'Failed to update profile' });
  }
});

// POST /api/auth/change-password
router.post('/change-password', authMiddleware, async (req, res) => {
  try {
    const { current_password, new_password } = req.body;
    if (!current_password || !new_password) {
      return res.status(400).json({ success: false, message: 'Both passwords are required' });
    }
    if (new_password.length < 8) {
      return res.status(400).json({ success: false, message: 'New password must be at least 8 characters' });
    }

    const result = await query('SELECT password_hash FROM users WHERE id = ?', [req.user.userId]);
    const user = result.rows[0];

    const isValid = await bcrypt.compare(current_password, user.password_hash);
    if (!isValid) {
      return res.status(400).json({ success: false, message: 'Current password is incorrect' });
    }

    const newHash = await bcrypt.hash(new_password, parseInt(process.env.BCRYPT_ROUNDS) || 12);
    await query(
      'UPDATE users SET password_hash = ?, token_version = token_version + 1, updated_at = CURRENT_TIMESTAMP WHERE id = ?',
      [newHash, req.user.userId]
    );
    await query('DELETE FROM refresh_tokens WHERE user_id = ?', [req.user.userId]);

    res.json({ success: true, message: 'Password changed successfully' });
  } catch (error) {
    logError(error, typeof req !== 'undefined' ? req : {}, { feature: 'auth' });
    res.status(500).json({ success: false, message: 'Failed to change password' });
  }
});

// GET /api/auth/users (admin only)
router.get('/users', authMiddleware, requireRole('admin'), async (req, res) => {
  try {
    const result = await query(
      'SELECT id, email, full_name, role, phone, is_active, last_login, created_at, permissions FROM users ORDER BY created_at DESC'
    );
    res.json({ success: true, data: result.rows });
  } catch (error) {
    logError(error, typeof req !== 'undefined' ? req : {}, { feature: 'auth' });
    res.status(500).json({ success: false, message: 'Failed to fetch users' });
  }
});

// POST /api/auth/users (admin only)
router.post('/users', authMiddleware, requireRole('admin'), requirePlanLimit('users'), async (req, res) => {
  try {
    const { email, password, full_name, role, phone, permissions } = req.body;
    if (!email || !password || !full_name || !role) {
      return res.status(400).json({ success: false, message: 'Email, password, name, and role are required' });
    }

    const hash = await bcrypt.hash(password, 12);
    const permsJson = JSON.stringify(permissions || []);
    const createdUser = await withPlanQuotaLock(req.user.companyId, 'users', 1, async (tx) => {
      const result = await tx.query(
        'INSERT INTO users (email, password_hash, full_name, role, phone, created_by, permissions) VALUES (?, ?, ?, ?, ?, ?, ?)',
        [email.toLowerCase(), hash, full_name, role, phone, req.user.userId, permsJson]
      );
      const created = await tx.query(
        'SELECT id, email, full_name, role, permissions FROM users WHERE id = ?',
        [result.insertId]
      );
      return created.rows[0];
    });
    if (req.user.companyId) {
      await syncUserDirectoryEntry(email.toLowerCase(), req.user.companyId, true);
    }

    res.status(201).json({ success: true, data: createdUser, message: 'User created successfully' });
  } catch (error) {
    if (error.statusCode) {
      return res.status(error.statusCode).json({
        success: false,
        errorCode: error.errorCode || 'PLAN_LIMIT_ERROR',
        message: error.message,
      });
    }
    logError(error, typeof req !== 'undefined' ? req : {}, { feature: 'auth' });
    if (error.code === 'ER_DUP_ENTRY' || error.errno === 1062 || error.sqlState === '23000' || error.code === '23505' || error.code === 'SQLITE_CONSTRAINT_UNIQUE' || (error.message && (error.message.includes('Duplicate') || error.message.includes('UNIQUE')))) {
      return res.status(400).json({ success: false, message: 'Email already exists' });
    }
    res.status(500).json({ success: false, message: 'Failed to create user' });
  }
});
// POST /api/auth/forgot-password
router.post('/forgot-password', async (req, res) => {
  const genericSuccess = {
    success: true,
    message: 'If an account exists, a password reset email has been sent.',
  };
  try {
    const { email, company_slug } = req.body || {};
    if (typeof email !== 'string' || !email.trim()) {
      return res.status(400).json({ success: false, message: 'Email is required' });
    }

    const cleanEmail = email.trim().toLowerCase();
    const resolved = await resolveAuthTenant(req, {
      email: cleanEmail,
      slug: typeof company_slug === 'string' && company_slug.trim() ? company_slug : null,
    });
    if (resolved.error) {
      // Do not reveal whether an email address is registered in any workspace.
      if (resolved.error.errorCode === ERROR_CODES.INVALID_CREDENTIALS) {
        return res.json(genericSuccess);
      }
      return res.status(resolved.error.status).json({
        success: false,
        errorCode: resolved.error.errorCode,
        message: resolved.error.message,
      });
    }
    const tenantCtx = resolved.tenant;
    if (tenantCtx) req.tenant = tenantCtx;

    return await runMaybeWithTenant(tenantCtx, async () => {
      const result = await query('SELECT * FROM users WHERE email = ? AND is_active = 1', [cleanEmail]);
      if (result.rows.length === 0) {
        return res.json(genericSuccess);
      }

      const user = result.rows[0];
      const resetToken = crypto.randomBytes(32).toString('hex');
      const hashedToken = crypto.createHash('sha256').update(resetToken).digest('hex');
      const expiresAt = new Date(Date.now() + 24 * 60 * 60 * 1000)
        .toISOString()
        .slice(0, 19)
        .replace('T', ' ');

      const resetUrl = buildPasswordResetUrl(tenantCtx, resetToken);

      const emailHtml = `
      <div style="font-family: sans-serif; max-width: 600px; margin: 0 auto; color: #333;">
        <h2 style="color: #0f766e;">Password Reset Request</h2>
        <p>Hello ${user.full_name},</p>
        <p>We received a request to reset your password. Click the button below to choose a new one:</p>
        <a href="${resetUrl}" style="display: inline-block; padding: 12px 24px; background-color: #0f766e; color: white; text-decoration: none; border-radius: 6px; margin: 20px 0;">Reset Password</a>
        <p>If you didn't request this, you can safely ignore this email. The link will expire in 24 hours.</p>
        <p style="margin-top: 40px; font-size: 12px; color: #777;">Security Agency Administration</p>
      </div>
    `;

      // Send email FIRST — only persist token in DB if email succeeds
      await sendEmail({
        to: user.email,
        subject: 'Password Reset Request',
        html: emailHtml,
        text: `You requested a password reset. Please go to: ${resetUrl}`
      });

      await query(
        'UPDATE users SET reset_token = ?, reset_token_expires = ? WHERE id = ?',
        [hashedToken, expiresAt, user.id]
      );

      return res.json(genericSuccess);
    });
  } catch (error) {
    logError(error, typeof req !== 'undefined' ? req : {}, { feature: 'auth' });
    logger.error('Forgot password error:', error);

    if (error.message?.includes('SMTP is not fully configured')) {
      return res.status(503).json({
        success: false,
        message: 'Email service is not configured. Contact your administrator to set up SMTP in Settings.'
      });
    }

    res.status(500).json({ success: false, message: 'Failed to process password reset request' });
  }
});

// GET /api/auth/validate-reset-token/:token
router.get('/validate-reset-token/:token', async (req, res) => {
  try {
    const { token } = req.params;
    if (!token) {
      return res.status(400).json({ success: false, message: 'Token is required' });
    }

    const rawSlug = req.query.company_slug || req.query.company || null;
    const resolved = await resolveAuthTenant(req, {
      slug: typeof rawSlug === 'string' && rawSlug.trim() ? rawSlug : null,
    });
    if (resolved.error) {
      return res.status(resolved.error.status).json({
        success: false,
        errorCode: resolved.error.errorCode,
        message: resolved.error.message,
      });
    }
    const tenantCtx = resolved.tenant;
    if (tenantCtx) req.tenant = tenantCtx;

    return await runMaybeWithTenant(tenantCtx, async () => {
      const hashedToken = crypto.createHash('sha256').update(token).digest('hex');
      const result = await query(
        'SELECT id FROM users WHERE reset_token = ? AND reset_token_expires > CURRENT_TIMESTAMP',
        [hashedToken]
      );

      if (result.rows.length === 0) {
        return res.status(400).json({ success: false, message: 'Reset link is invalid or has expired' });
      }

      return res.json({ success: true, message: 'Token is valid' });
    });
  } catch (error) {
    logger.error('Validate reset token error:', error);
    res.status(500).json({ success: false, message: 'Failed to validate reset token' });
  }
});

// POST /api/auth/reset-password
router.post('/reset-password', async (req, res) => {
  try {
    const { token, new_password, company_slug } = req.body || {};
    if (!token || !new_password) {
      return res.status(400).json({ success: false, message: 'Token and new password are required' });
    }
    if (typeof new_password !== 'string' || new_password.length < 8) {
      return res.status(400).json({ success: false, message: 'Password must be at least 8 characters' });
    }

    const rawSlug = company_slug || req.query.company_slug || req.query.company || null;
    const resolved = await resolveAuthTenant(req, {
      slug: typeof rawSlug === 'string' && rawSlug.trim() ? rawSlug : null,
    });
    if (resolved.error) {
      return res.status(resolved.error.status).json({
        success: false,
        errorCode: resolved.error.errorCode,
        message: resolved.error.message,
      });
    }
    const tenantCtx = resolved.tenant;
    if (tenantCtx) req.tenant = tenantCtx;

    return await runMaybeWithTenant(tenantCtx, async () => {
      const hashedToken = crypto.createHash('sha256').update(token).digest('hex');

      const outcome = await dbConnection.withTransaction(async (tx) => {
        const userResult = await tx.query(
          'SELECT id, password_hash FROM users WHERE reset_token = ? AND reset_token_expires > CURRENT_TIMESTAMP FOR UPDATE',
          [hashedToken]
        );

        if (userResult.rows.length === 0) {
          return { status: 400, message: 'Token is invalid or has expired' };
        }

        const user = userResult.rows[0];
        const isSamePassword = await bcrypt.compare(new_password, user.password_hash);
        if (isSamePassword) {
          return { status: 400, message: 'New password must be different from your current password.' };
        }

        const newHash = await bcrypt.hash(new_password, parseInt(process.env.BCRYPT_ROUNDS) || 12);

        await tx.query(
          'UPDATE users SET password_hash = ?, reset_token = NULL, reset_token_expires = NULL, token_version = token_version + 1, updated_at = CURRENT_TIMESTAMP WHERE id = ?',
          [newHash, user.id]
        );
        await tx.query('DELETE FROM refresh_tokens WHERE user_id = ?', [user.id]);

        return { status: 200, userId: user.id };
      });

      if (outcome.status !== 200) {
        return res.status(outcome.status).json({ success: false, message: outcome.message });
      }

      logger.info(`Password successfully reset for user ID: ${outcome.userId}`);
      return res.json({ success: true, message: 'Password has been reset successfully. You can now login.' });
    });
  } catch (error) {
    logError(error, typeof req !== 'undefined' ? req : {}, { feature: 'auth' });
    logger.error('Reset password error:', error);
    res.status(500).json({ success: false, message: 'Failed to reset password' });
  }
});

// SETUP ENDPOINTS - For first-time initialization

// GET /api/auth/setup-status
// Check if initial setup is complete (unauthenticated)
router.get('/setup-status', async (req, res) => {
  try {
    if (isMultiTenantEnabled() && !req.tenant && !getTenantContext()) {
      return res.json({
        success: true,
        setupComplete: true,
        multiTenant: true,
        message: 'Managed SaaS workspace provisioning enabled'
      });
    }
    const result = await query('SELECT COUNT(*) as count FROM users WHERE role = ?', ['admin']);
    const adminCount = result.rows[0].count;

    res.json({
      success: true,
      setupComplete: adminCount > 0,
      message: adminCount > 0 ? 'Setup complete' : 'Setup required'
    });
  } catch (err) {
    logger.error('Error checking setup status:', err);
    res.status(500).json({
      success: false,
      errorCode: ERROR_CODES.DATABASE_ERROR,
      message: 'Error checking setup status'
    });
  }
});

// POST /api/auth/setup-init
// Initialize first admin account atomically (one-time use, protected by MySQL advisory lock + optional/prod-required nonce)
router.post('/setup-init', setupLimiter, async (req, res) => {
  let conn = null;
  let lockAcquired = false;
  let newAdminId = null;

  try {
    if (isMultiTenantEnabled() && !req.tenant && !getTenantContext()) {
      return res.status(403).json({
        success: false,
        errorCode: 'SETUP_DISABLED_IN_SAAS',
        message: 'Use company sign-up to provision a new workspace in SaaS mode.'
      });
    }
    const { email, password, full_name, seed_test_data } = req.body;

    if (typeof email !== 'string' || typeof password !== 'string' || !email.trim() || !password) {
      return res.status(400).json({
        success: false,
        errorCode: ERROR_CODES.MISSING_FIELDS,
        message: 'Email and password are required'
      });
    }

    if (password.length < 8) {
      return res.status(400).json({
        success: false,
        errorCode: ERROR_CODES.PASSWORD_TOO_SHORT,
        message: 'Password must be at least 8 characters'
      });
    }

    const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
    if (!emailRegex.test(email)) {
      return res.status(400).json({
        success: false,
        errorCode: ERROR_CODES.INVALID_EMAIL_FORMAT,
        message: 'Invalid email format'
      });
    }

    const pool = dbConnection.pool;
    if (!pool) {
      return res.status(503).json({
        success: false,
        errorCode: ERROR_CODES.DATABASE_ERROR,
        message: 'Database not ready'
      });
    }

    const activeTenant = req.tenant || getTenantContext();
    const lockName = activeTenant?.dbName
      ? `security_firm_setup_${activeTenant.dbName}`.slice(0, 64)
      : 'security_firm_setup_init';

    conn = await pool.getConnection();
    const [lockRows] = await conn.query('SELECT GET_LOCK(?, 10) AS acquired', [lockName]);
    lockAcquired = lockRows[0]?.acquired === 1;
    if (!lockAcquired) {
      return res.status(409).json({
        success: false,
        errorCode: 'SETUP_IN_PROGRESS',
        message: 'Initial setup is already in progress. Please retry shortly.'
      });
    }

    await conn.beginTransaction();

    // Check inside the lock so concurrent setup requests cannot race
    const [adminRows] = await conn.execute(
      'SELECT COUNT(*) AS count FROM users WHERE role = ?',
      ['admin']
    );
    if (Number(adminRows[0]?.count || 0) > 0) {
      await conn.rollback();
      return res.status(400).json({
        success: false,
        errorCode: 'ADMIN_EXISTS',
        message: 'Admin account already exists. Setup is complete.'
      });
    }

    if (!isValidSetupNonce(req)) {
      await conn.rollback();
      return res.status(403).json({
        success: false,
        errorCode: 'INVALID_SETUP_NONCE',
        message: 'Valid setup nonce is required for initial admin creation.'
      });
    }

    const hash = await bcrypt.hash(password, parseInt(process.env.BCRYPT_ROUNDS) || 12);
    const [insertResult] = await conn.execute(
      `INSERT INTO users (email, password_hash, full_name, role, is_active, token_version, created_at)
       VALUES (?, ?, ?, ?, 1, 0, CURRENT_TIMESTAMP)`,
      [
        email.toLowerCase().trim(),
        hash,
        typeof full_name === 'string' && full_name.trim() ? full_name.trim() : 'Administrator',
        'admin'
      ]
    );

    newAdminId = insertResult.insertId;
    await conn.commit();
    if (activeTenant?.companyId) {
      await syncUserDirectoryEntry(email.toLowerCase().trim(), activeTenant.companyId, true);
    }
    logger.info(`Admin account created during setup: ${email}`);
  } catch (err) {
    if (conn) {
      try { await conn.rollback(); } catch (_) {}
    }
    logError(err, req, { feature: 'setup' });
    logger.error('Setup init error:', err);
    return res.status(500).json({
      success: false,
      errorCode: ERROR_CODES.INTERNAL_SERVER_ERROR,
      message: 'Failed to create admin account'
    });
  } finally {
    if (conn) {
      if (lockAcquired) {
        const activeTenant = req.tenant || getTenantContext();
        const lockName = activeTenant?.dbName
          ? `security_firm_setup_${activeTenant.dbName}`.slice(0, 64)
          : 'security_firm_setup_init';
        try { await conn.query('SELECT RELEASE_LOCK(?)', [lockName]); } catch (_) {}
      }
      conn.release();
    }
  }

  // Optional seed runs separately after releasing the setup lock
  if (req.body?.seed_test_data && newAdminId) {
    try {
      await seedTestData(newAdminId);
      logger.info('Test data seeded during setup');
    } catch (seedErr) {
      logger.warn('Test data seeding failed (non-critical):', seedErr.message);
    }
  }

  return res.json({
    success: true,
    message: 'Admin account created successfully. You can now login.'
  });
});

// Helper: Seed test data (clients)
async function seedTestData(adminId = 1) {
  const clientsData = [
    { name: 'Royal Residency', rate: 45000 },
    { name: 'Green Heights', rate: 50000 },
    { name: 'Sunrise Tower', rate: 55000 },
    { name: 'Shanti Complex', rate: 48000 },
    { name: 'Metro Apartments', rate: 52000 },
    { name: 'Golden Villa', rate: 60000 },
    { name: 'Silver Park', rate: 42000 },
    { name: 'Diamond Enclave', rate: 65000 },
    { name: 'Pearl Heights', rate: 58000 },
    { name: 'Crystal Point', rate: 51000 },
    { name: 'Heritage Square', rate: 46000 },
    { name: 'Prestige Gardens', rate: 54000 },
    { name: 'Elite Tower', rate: 62000 },
    { name: 'Prime Avenue', rate: 49000 },
    { name: 'Supreme Horizon', rate: 57000 },
    { name: 'Grand Skyline', rate: 64000 },
    { name: 'Saffron Palace', rate: 43000 },
    { name: 'Lotus Garden', rate: 53000 },
    { name: 'Maple Enclave', rate: 47000 },
    { name: 'Cedar Point', rate: 61000 }
  ];

  const today = new Date().toISOString().split('T')[0];

  for (const client of clientsData) {
    try {
      await query(`
        INSERT INTO clients (name, address, city, state, postal_code, email, phone, contact_person,
          contract_start_date, monthly_rate, billing_cycle, is_active, created_by)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?)
      `, [
        client.name,
        '123, Ahmedabad',
        'Ahmedabad',
        'Gujarat',
        '380001',
        `${client.name.toLowerCase().replace(/\s+/g, '.')}@test.com`,
        '9999999999',
        'Test Contact',
        today,
        client.rate,
        1,
        adminId
      ]);
    } catch (err) {
      // Skip if insert fails (e.g., duplicate)
    }
  }
}

module.exports = router;
