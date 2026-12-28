const express = require('express');
const router = express.Router();
const { authMiddleware, requireRole, requirePermission } = require('../middleware/auth');
const { validateIdParam } = require('../middleware/validators');
const { logAudit } = require('../middleware/audit');
const dpdpService = require('../services/dpdp/dpdpService');
const logger = require('../utils/logger');

router.use(authMiddleware);

function handleErr(res, err, fallback) {
  if (err.statusCode) {
    return res.status(err.statusCode).json({
      success: false,
      errorCode: err.errorCode || 'DPDP_ERROR',
      message: err.message,
    });
  }
  logger.error(fallback, err.message);
  return res.status(500).json({ success: false, message: fallback });
}

// Consents
router.get('/consents', requirePermission('manage_settings', 'manage_employees'), async (req, res) => {
  try {
    const data = await dpdpService.listConsents({
      subjectType: req.query.subject_type,
      subjectId: req.query.subject_id,
    });
    res.json({ success: true, data });
  } catch (err) {
    handleErr(res, err, 'Failed to list consents');
  }
});

router.post('/consents', requirePermission('manage_settings', 'manage_employees'), async (req, res) => {
  try {
    const { subject_type, subject_id, purpose, notice_version, consented, metadata } = req.body || {};
    const record = await dpdpService.recordConsent({
      subjectType: subject_type,
      subjectId: subject_id,
      purpose,
      noticeVersion: notice_version || '1.0',
      consented: consented !== false,
      ipAddress: req.ip,
      metadata,
    });
    await logAudit(req, 'dpdp_consents', record.id, 'create', `Recorded DPDP consent for ${subject_type}#${subject_id}`);
    res.status(201).json({ success: true, data: record });
  } catch (err) {
    handleErr(res, err, 'Failed to record consent');
  }
});

router.post('/consents/:id/withdraw', validateIdParam('id'), requirePermission('manage_settings', 'manage_employees'), async (req, res) => {
  try {
    const record = await dpdpService.withdrawConsent({
      consentId: req.params.id,
      actorId: req.user.userId,
    });
    await logAudit(req, 'dpdp_consents', record.id, 'update', `Withdrew DPDP consent #${req.params.id}`);
    res.json({ success: true, data: record });
  } catch (err) {
    handleErr(res, err, 'Failed to withdraw consent');
  }
});

// Data access export (DPDP right to access)
router.get('/employees/:id/export', validateIdParam('id'), requireRole('admin'), async (req, res) => {
  try {
    const revealPii = req.query.reveal === 'true';
    const bundle = await dpdpService.exportEmployeeData(req.params.id, {
      actorId: req.user.userId,
      revealPii,
    });
    await logAudit(req, 'dpdp_requests', req.params.id, 'view', `DPDP data export for employee #${req.params.id}`);
    res.json({ success: true, data: bundle });
  } catch (err) {
    handleErr(res, err, 'Failed to export employee data');
  }
});

// Erasure workflow (respects statutory payroll/tax retention)
router.post('/employees/:id/erase', validateIdParam('id'), requireRole('admin'), async (req, res) => {
  try {
    const result = await dpdpService.eraseEmployeePii(req.params.id, {
      actorId: req.user.userId,
    });
    await logAudit(req, 'employees', req.params.id, 'update', `DPDP erasure processed (${result.status})`);
    res.json({ success: true, data: result });
  } catch (err) {
    handleErr(res, err, 'Failed to process erasure request');
  }
});

// Breach register & notifications (admin only)
router.get('/breaches', requireRole('admin'), async (req, res) => {
  try {
    const data = await dpdpService.listBreaches();
    res.json({ success: true, data });
  } catch (err) {
    handleErr(res, err, 'Failed to list breach logs');
  }
});

router.post('/breaches', requireRole('admin'), async (req, res) => {
  try {
    const { severity, summary, affected_records_count, containment_notes } = req.body || {};
    const record = await dpdpService.logBreach({
      severity,
      summary,
      affectedRecordsCount: affected_records_count,
      containmentNotes: containment_notes,
      reportedBy: req.user.userId,
    });
    await logAudit(req, 'dpdp_breach_logs', record.id, 'create', `Logged DPDP breach (${record.severity})`);
    res.status(201).json({ success: true, data: record });
  } catch (err) {
    handleErr(res, err, 'Failed to log breach');
  }
});

router.patch('/breaches/:id', validateIdParam('id'), requireRole('admin'), async (req, res) => {
  try {
    const { reported_to_board, reported_to_principals, containment_notes } = req.body || {};
    const record = await dpdpService.updateBreachNotification(req.params.id, {
      reportedToBoard: Boolean(reported_to_board),
      reportedToPrincipals: Boolean(reported_to_principals),
      containmentNotes: containment_notes,
    });
    res.json({ success: true, data: record });
  } catch (err) {
    handleErr(res, err, 'Failed to update breach record');
  }
});

// Retention policies
router.get('/retention-policies', requirePermission('manage_settings'), async (req, res) => {
  try {
    const data = await dpdpService.listRetentionPolicies();
    res.json({ success: true, data });
  } catch (err) {
    handleErr(res, err, 'Failed to load retention policies');
  }
});

router.post('/retention-policies/enforce', requireRole('admin'), async (req, res) => {
  try {
    const summary = await dpdpService.enforceRetentionPolicies();
    await logAudit(req, 'dpdp_retention_policies', null, 'delete', `Retention enforcement run: ${JSON.stringify(summary)}`);
    res.json({ success: true, data: summary });
  } catch (err) {
    handleErr(res, err, 'Failed to enforce retention policies');
  }
});

module.exports = router;
