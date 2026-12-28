const { logError, ERROR_SEVERITY, ERROR_CATEGORY } = require('../utils/enhancedErrorLogger');

/**
 * Global error handler middleware
 * Catches ANY error thrown in route handlers and logs it
 */
function globalErrorHandler(err, req, res, next) {
  const errMsg = err?.message || '';
  console.error('Global Error Handler:', errMsg || err);

  // Handle Multer upload errors with accurate 4xx statuses
  if (err?.code === 'LIMIT_FILE_SIZE') {
    return res.status(413).json({ success: false, message: 'Uploaded file exceeds maximum allowed size' });
  }
  if (err?.name === 'MulterError') {
    return res.status(400).json({ success: false, message: `Upload error: ${errMsg}` });
  }
  if (errMsg === 'Not allowed by CORS') {
    return res.status(403).json({ success: false, message: 'Origin not allowed' });
  }

  let severity = ERROR_SEVERITY.HIGH;
  let category = ERROR_CATEGORY.UNKNOWN;

  if (errMsg.includes('database') || errMsg.includes('query')) {
    category = ERROR_CATEGORY.DATABASE;
    severity = ERROR_SEVERITY.CRITICAL;
  } else if (errMsg.includes('auth')) {
    category = ERROR_CATEGORY.AUTH;
    severity = ERROR_SEVERITY.MEDIUM;
  } else if (errMsg.includes('validation')) {
    category = ERROR_CATEGORY.VALIDATION;
    severity = ERROR_SEVERITY.LOW;
  }

  logError({
    error: err,
    req,
    severity,
    category,
    feature: req.route?.path || 'unknown',
    extra: {
      handler: 'globalErrorHandler',
      statusCode: err.statusCode || 500
    }
  });

  const statusCode = err.statusCode || 500;
  const message = process.env.NODE_ENV === 'production' && statusCode >= 500
    ? 'An error occurred'
    : (errMsg || 'An error occurred');

  res.status(statusCode).json({
    success: false,
    message,
    ...(process.env.NODE_ENV !== 'production' && { error: errMsg })
  });
}

module.exports = globalErrorHandler;
