const crypto = require('crypto');

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);
const EXEMPT_PREFIXES = [
  '/api/billing/webhook',
  '/api/auth/login',
  '/api/auth/setup-init',
  '/api/auth/forgot-password',
  '/api/auth/reset-password',
  '/api/saas/signup',
];

function getCsrfCookieOptions() {
  return {
    httpOnly: false,
    secure: process.env.NODE_ENV === 'production',
    sameSite: 'strict',
    path: '/',
    maxAge: 7 * 24 * 60 * 60 * 1000,
  };
}

function generateCsrfToken() {
  return crypto.randomBytes(32).toString('hex');
}

function issueCsrfCookie(res) {
  const token = generateCsrfToken();
  res.cookie('csrfToken', token, getCsrfCookieOptions());
  return token;
}

function tokensEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || !a || !b) return false;
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

/**
 * Double-submit CSRF protection for cookie-authenticated state-changing requests.
 * Requests without an auth cookie (e.g., server-to-server webhooks or Bearer API tests)
 * are unaffected; requests authenticated via the HttpOnly `token` or `refreshToken`
 * cookie must present a matching `X-CSRF-Token` header on mutating methods.
 */
function csrfMiddleware(req, res, next) {
  const hasAuthCookie = Boolean(req.cookies?.token || req.cookies?.refreshToken);

  if (SAFE_METHODS.has(req.method)) {
    if (hasAuthCookie && !req.cookies?.csrfToken) {
      issueCsrfCookie(res);
    }
    return next();
  }

  if (!hasAuthCookie) {
    return next();
  }

  const reqPath = (req.originalUrl || req.url || '').split('?')[0];
  if (EXEMPT_PREFIXES.some((prefix) => reqPath.startsWith(prefix))) {
    return next();
  }

  const cookieToken = req.cookies?.csrfToken;
  const headerToken = req.get('x-csrf-token');

  if (!tokensEqual(cookieToken, headerToken)) {
    return res.status(403).json({
      success: false,
      errorCode: 'CSRF_TOKEN_INVALID',
      message: 'Invalid or missing CSRF token',
    });
  }

  return next();
}

module.exports = {
  csrfMiddleware,
  issueCsrfCookie,
  generateCsrfToken,
  getCsrfCookieOptions,
};
