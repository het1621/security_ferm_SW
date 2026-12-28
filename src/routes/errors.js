const express = require('express');
const router = express.Router();
const { query } = require('../database/connection');
const { authMiddleware, requirePermission } = require('../middleware/auth');
const { logError, redactSensitiveString, ERROR_SEVERITY, ERROR_CATEGORY } = require('../utils/enhancedErrorLogger');
const logger = require('../utils/logger');

// POST /api/errors (Used by Frontend Error Interceptor)
router.post('/', async (req, res) => {
  try {
    const { error_type, error_message, stack_trace, endpoint, method, additional_data, severity, category } = req.body;

    // Enforce size caps and redact tokens/PII before persisting
    const safeMessage = typeof error_message === 'string' ? redactSensitiveString(error_message.substring(0, 500)) : '';
    const safeStack = typeof stack_trace === 'string' ? redactSensitiveString(stack_trace.substring(0, 10000)) : '';

    await logError({
      error: { message: safeMessage, stack: safeStack, name: error_type },
      req,
      severity: severity || ERROR_SEVERITY.HIGH,
      category: category || ERROR_CATEGORY.FRONTEND,
      feature: 'frontend_client',
      endpoint: endpoint,
      method: method,
      extra: typeof additional_data === 'object' && additional_data !== null ? additional_data : undefined
    });

    res.status(201).json({ success: true });
  } catch (err) {
    logger.error('Failed to log error to DB:', err.message);
    res.status(500).json({ success: false });
  }
});

// All diagnostic read/mutation endpoints require an authenticated user with view_dev_errors (or admin role).
router.use(authMiddleware);
router.use(requirePermission('view_dev_errors'));

router.get('/stats', async (req, res) => {
  try {
    const result = await query(
      `SELECT severity, COUNT(*) as count FROM error_logs WHERE is_resolved = 0 GROUP BY severity`
    );
    const stats = { critical: 0, high: 0, medium: 0, low: 0, info: 0 };
    result.rows.forEach(r => {
      if (stats[r.severity] !== undefined) stats[r.severity] = parseInt(r.count);
    });
    const total = await query(`SELECT COUNT(*) as count FROM error_logs WHERE is_resolved = 0`);
    res.json({ success: true, data: { ...stats, total: parseInt(total.rows[0].count) } });
  } catch (e) {
    logger.error('Failed to fetch error stats:', e);
    res.status(500).json({ success: false, message: 'Failed to fetch stats' });
  }
});

// GET /api/errors
router.get('/', async (req, res) => {
  try {
    const { is_resolved, severity, category, search, page = 1, limit = 50 } = req.query;
    let whereConditions = [];
    let params = [];
    let paramCount = 1;

    if (is_resolved && is_resolved !== 'all') {
      whereConditions.push('e.is_resolved = ?');
      params.push(is_resolved === 'resolved' ? 1 : 0);
    }

    if (severity && severity !== 'all') {
      whereConditions.push('e.severity = ?');
      params.push(severity);
    }

    if (category && category !== 'all') {
      whereConditions.push('e.error_type = ?');
      params.push(category);
    }

    if (search) {
      whereConditions.push('(e.error_message LIKE ? OR e.endpoint LIKE ? OR e.feature LIKE ?)');
      params.push(`%${search}%`, `%${search}%`, `%${search}%`);
    }

    const safeLimit = Math.min(parseInt(limit, 10) || 50, 500);
    const safePage = Math.max(parseInt(page, 10) || 1, 1);
    const whereClause = whereConditions.length > 0 ? `WHERE ${whereConditions.join(' AND ')}` : '';
    const offset = (safePage - 1) * safeLimit;

    const result = await query(
      `SELECT e.*, u.full_name as user_name
       FROM error_logs e
       LEFT JOIN users u ON e.user_id = u.id
       ${whereClause}
       ORDER BY e.created_at DESC
       LIMIT ? OFFSET ?`,
      [...params, safeLimit, offset]
    );

    const countResult = await query(`SELECT COUNT(*) AS count FROM error_logs e ${whereClause}`, params);
    const total = parseInt(countResult.rows[0].count);

    res.json({
      success: true,
      data: result.rows,
      pagination: {
        total,
        page: safePage,
        limit: safeLimit,
        pages: Math.ceil(total / safeLimit)
      }
    });
  } catch (error) {
    logger.error('Get errors error:', error);
    res.status(500).json({ success: false, message: 'Failed to fetch error logs' });
  }
});

// DELETE /api/errors/clear-resolved
router.delete('/clear-resolved', async (req, res) => {
  try {
    if (req.query.confirm !== 'true') {
      return res.status(400).json({ success: false, message: 'Missing confirm=true param' });
    }

    logger.info(`Resolved errors cleared by user ID: ${req.user.userId}`, { ip: req.ip });

    await query('DELETE FROM error_logs WHERE is_resolved = 1');
    res.json({ success: true, message: 'Resolved errors cleared' });
  } catch (error) {
    res.status(500).json({ success: false, message: 'Failed to clear resolved errors' });
  }
});

// PATCH /api/errors/:id/resolve
router.patch('/:id/resolve', async (req, res) => {
  try {
    const result = await query(
      `UPDATE error_logs SET is_resolved = 1, resolved_at = CURRENT_TIMESTAMP WHERE id = ?`,
      [req.params.id]
    );
    if (result.rowCount === 0) return res.status(404).json({ success: false, message: 'Not found' });
    res.json({ success: true, message: 'Error marked as resolved' });
  } catch (error) {
    res.status(500).json({ success: false, message: 'Failed to resolve error' });
  }
});

module.exports = router;
