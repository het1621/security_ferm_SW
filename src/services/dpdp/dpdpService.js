const fs = require('fs');
const path = require('path');
const { query, withTransaction } = require('../../database/connection');
const { sanitizeEmployeePii } = require('../../utils/fieldEncryption');
const { getTenantPrivateDir, resolveSafePath, removeFileSafe } = require('../../utils/fileStorage');
const logger = require('../../utils/logger');

const STATUTORY_RETENTION_REASON =
  'Direct PII erased and documents removed; anonymised payroll, tax, and attendance ledgers retained for statutory compliance under Indian Income Tax, CGST, and Labour laws.';

function makeHttpError(statusCode, errorCode, message) {
  const err = new Error(message);
  err.statusCode = statusCode;
  err.errorCode = errorCode;
  return err;
}

async function recordConsent({
  subjectType,
  subjectId,
  purpose,
  noticeVersion = '1.0',
  consented = true,
  ipAddress = null,
  metadata = null,
}) {
  if (!['employee', 'user', 'client_contact'].includes(subjectType)) {
    throw makeHttpError(400, 'INVALID_SUBJECT_TYPE', 'Invalid subject_type');
  }
  if (!Number.isInteger(Number(subjectId)) || Number(subjectId) <= 0) {
    throw makeHttpError(400, 'INVALID_SUBJECT_ID', 'Valid subject_id is required');
  }
  if (typeof purpose !== 'string' || !purpose.trim()) {
    throw makeHttpError(400, 'INVALID_PURPOSE', 'Consent purpose is required');
  }

  const ins = await query(
    `INSERT INTO dpdp_consents
       (subject_type, subject_id, purpose, notice_version, consented, consented_at, withdrawn_at, ip_address, metadata_json)
     VALUES (?, ?, ?, ?, ?, CURRENT_TIMESTAMP, ?, ?, ?)`,
    [
      subjectType,
      Number(subjectId),
      purpose.trim(),
      String(noticeVersion).slice(0, 32),
      consented ? 1 : 0,
      consented ? null : new Date(),
      ipAddress,
      metadata ? JSON.stringify(metadata) : null,
    ]
  );

  const res = await query('SELECT * FROM dpdp_consents WHERE id = ?', [ins.insertId]);
  return res.rows[0];
}

async function withdrawConsent({ consentId, actorId = null }) {
  const existing = await query('SELECT * FROM dpdp_consents WHERE id = ?', [consentId]);
  if (existing.rows.length === 0) {
    throw makeHttpError(404, 'CONSENT_NOT_FOUND', 'Consent record not found');
  }
  const row = existing.rows[0];

  await query(
    'UPDATE dpdp_consents SET consented = 0, withdrawn_at = CURRENT_TIMESTAMP WHERE id = ?',
    [consentId]
  );
  await query(
    `INSERT INTO dpdp_requests (request_type, subject_type, subject_id, requested_by, status, result_summary_json, completed_at)
     VALUES ('withdrawal', ?, ?, ?, 'completed', ?, CURRENT_TIMESTAMP)`,
    [row.subject_type, row.subject_id, actorId, JSON.stringify({ consent_id: Number(consentId), purpose: row.purpose })]
  );

  const updated = await query('SELECT * FROM dpdp_consents WHERE id = ?', [consentId]);
  return updated.rows[0];
}

async function listConsents({ subjectType, subjectId } = {}) {
  const conditions = [];
  const params = [];
  if (subjectType) { conditions.push('subject_type = ?'); params.push(subjectType); }
  if (subjectId) { conditions.push('subject_id = ?'); params.push(Number(subjectId)); }
  const where = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
  const res = await query(`SELECT * FROM dpdp_consents ${where} ORDER BY created_at DESC LIMIT 200`, params);
  return res.rows;
}

async function exportEmployeeData(employeeId, { actorId = null, revealPii = false } = {}) {
  const id = Number(employeeId);
  const empRes = await query('SELECT * FROM employees WHERE id = ?', [id]);
  if (empRes.rows.length === 0) {
    throw makeHttpError(404, 'EMPLOYEE_NOT_FOUND', 'Employee not found');
  }

  const profile = sanitizeEmployeePii(empRes.rows[0], { reveal: revealPii });
  const attendance = (await query('SELECT attendance_date, status, hours_worked FROM attendance WHERE employee_id = ? ORDER BY attendance_date DESC', [id])).rows;
  const payroll = (await query('SELECT payroll_month, days_worked, gross_salary, pf_deduction, esi_deduction, tax_deduction, total_deductions, net_salary, payment_status FROM payroll WHERE employee_id = ? ORDER BY payroll_month DESC', [id])).rows;
  const docs = (await query('SELECT id, file_name, uploaded_at FROM employee_documents WHERE employee_id = ? ORDER BY uploaded_at DESC', [id])).rows;
  const consents = (await query("SELECT id, purpose, notice_version, consented, consented_at, withdrawn_at FROM dpdp_consents WHERE subject_type = 'employee' AND subject_id = ? ORDER BY created_at DESC", [id])).rows;

  const bundle = {
    exported_at: new Date().toISOString(),
    subject_type: 'employee',
    subject_id: id,
    profile,
    attendance_records: attendance,
    payroll_records: payroll,
    documents: docs,
    consents,
  };

  await query(
    `INSERT INTO dpdp_requests (request_type, subject_type, subject_id, requested_by, status, result_summary_json, completed_at)
     VALUES ('access_export', 'employee', ?, ?, 'completed', ?, CURRENT_TIMESTAMP)`,
    [id, actorId, JSON.stringify({ attendance_count: attendance.length, payroll_count: payroll.length, document_count: docs.length })]
  );

  return bundle;
}

async function eraseEmployeePii(employeeId, { actorId = null } = {}) {
  const id = Number(employeeId);

  const outcome = await withTransaction(async (tx) => {
    const empRes = await tx.query('SELECT * FROM employees WHERE id = ? FOR UPDATE', [id]);
    if (empRes.rows.length === 0) {
      throw makeHttpError(404, 'EMPLOYEE_NOT_FOUND', 'Employee not found');
    }
    const emp = empRes.rows[0];
    if (emp.is_erased) {
      return { already_erased: true, employee_id: id, status: 'partially_retained' };
    }

    const docsRes = await tx.query('SELECT id, file_path FROM employee_documents WHERE employee_id = ?', [id]);
    const payrollCountRes = await tx.query('SELECT COUNT(*) AS cnt FROM payroll WHERE employee_id = ?', [id]);
    const hasStatutoryRecords = Number(payrollCountRes.rows[0]?.cnt || 0) > 0;

    // Anonymise direct PII while preserving foreign-key integrity for statutory payroll/tax history
    const placeholderName = `Erased Employee #${id}`;
    await tx.query(
      `UPDATE employees
       SET full_name = ?,
           phone = '0000000000',
           email = NULL,
           date_of_birth = NULL,
           address = NULL,
           city = NULL,
           aadhar_number = NULL,
           pan_number = NULL,
           bank_account_number = NULL,
           bank_ifsc_code = NULL,
           bank_name = NULL,
           bank_account_holder_name = NULL,
           aadhar_hash = NULL,
           pan_hash = NULL,
           bank_account_hash = NULL,
           emergency_contact_name = NULL,
           emergency_contact_phone = NULL,
           notes = 'PII erased under DPDP request',
           is_active = 0,
           is_erased = 1,
           erased_at = CURRENT_TIMESTAMP,
           updated_at = CURRENT_TIMESTAMP
       WHERE id = ?`,
      [placeholderName, id]
    );

    await tx.query('DELETE FROM employee_documents WHERE employee_id = ?', [id]);
    await tx.query(
      "UPDATE dpdp_consents SET consented = 0, withdrawn_at = COALESCE(withdrawn_at, CURRENT_TIMESTAMP) WHERE subject_type = 'employee' AND subject_id = ?",
      [id]
    );

    const status = hasStatutoryRecords ? 'partially_retained' : 'completed';
    const retentionReason = hasStatutoryRecords ? STATUTORY_RETENTION_REASON : null;

    await tx.query(
      `INSERT INTO dpdp_requests
         (request_type, subject_type, subject_id, requested_by, status, retention_reason, result_summary_json, completed_at)
       VALUES ('erasure', 'employee', ?, ?, ?, ?, ?, CURRENT_TIMESTAMP)`,
      [
        id,
        actorId,
        status,
        retentionReason,
        JSON.stringify({
          documents_deleted: docsRes.rows.length,
          payroll_records_retained: Number(payrollCountRes.rows[0]?.cnt || 0),
        }),
      ]
    );

    return {
      employee_id: id,
      status,
      retention_reason: retentionReason,
      docsToRemove: docsRes.rows.map((d) => d.file_path),
      payroll_records_retained: Number(payrollCountRes.rows[0]?.cnt || 0),
    };
  });

  // Delete physical private document files after DB commit
  if (outcome.docsToRemove && outcome.docsToRemove.length > 0) {
    const docsDir = getTenantPrivateDir('employee-docs');
    for (const storedName of outcome.docsToRemove) {
      const target = resolveSafePath(docsDir, path.basename(String(storedName || '')));
      if (target && fs.existsSync(target)) {
        removeFileSafe(target);
      }
    }
  }

  return {
    employee_id: outcome.employee_id,
    already_erased: Boolean(outcome.already_erased),
    status: outcome.status,
    retention_reason: outcome.retention_reason || null,
    documents_deleted: outcome.docsToRemove ? outcome.docsToRemove.length : 0,
    payroll_records_retained: outcome.payroll_records_retained || 0,
  };
}

async function logBreach({
  severity = 'high',
  summary,
  affectedRecordsCount = 0,
  containmentNotes = null,
  reportedBy = null,
}) {
  if (!['low', 'medium', 'high', 'critical'].includes(severity)) {
    throw makeHttpError(400, 'INVALID_SEVERITY', 'Invalid severity');
  }
  if (typeof summary !== 'string' || summary.trim().length < 10) {
    throw makeHttpError(400, 'INVALID_SUMMARY', 'Breach summary must be at least 10 characters');
  }

  const ins = await query(
    `INSERT INTO dpdp_breach_logs
       (severity, summary, affected_records_count, containment_notes, reported_by)
     VALUES (?, ?, ?, ?, ?)`,
    [severity, summary.trim(), Math.max(0, Number(affectedRecordsCount) || 0), containmentNotes, reportedBy]
  );

  logger.error('DPDP breach logged', { breach_id: ins.insertId, severity, affected_records_count: affectedRecordsCount });
  const res = await query('SELECT * FROM dpdp_breach_logs WHERE id = ?', [ins.insertId]);
  return res.rows[0];
}

async function updateBreachNotification(breachId, { reportedToBoard = false, reportedToPrincipals = false, containmentNotes }) {
  const existing = await query('SELECT * FROM dpdp_breach_logs WHERE id = ?', [breachId]);
  if (existing.rows.length === 0) {
    throw makeHttpError(404, 'BREACH_NOT_FOUND', 'Breach log not found');
  }
  const row = existing.rows[0];

  await query(
    `UPDATE dpdp_breach_logs
     SET reported_to_board_at = COALESCE(?, reported_to_board_at),
         reported_to_principals_at = COALESCE(?, reported_to_principals_at),
         containment_notes = COALESCE(?, containment_notes)
     WHERE id = ?`,
    [
      reportedToBoard ? new Date() : null,
      reportedToPrincipals ? new Date() : null,
      containmentNotes !== undefined ? containmentNotes : row.containment_notes,
      breachId,
    ]
  );
  const updated = await query('SELECT * FROM dpdp_breach_logs WHERE id = ?', [breachId]);
  return updated.rows[0];
}

async function listBreaches() {
  return (await query('SELECT * FROM dpdp_breach_logs ORDER BY detected_at DESC LIMIT 100')).rows;
}

async function listRetentionPolicies() {
  return (await query('SELECT * FROM dpdp_retention_policies ORDER BY data_category ASC')).rows;
}

/**
 * Purges ONLY non-statutory operational records marked auto_purge=1
 * (expired refresh_tokens and resolved error_logs past retention).
 * Never touches payroll, tax, or GST invoice statutory records.
 */
async function enforceRetentionPolicies() {
  const policies = await listRetentionPolicies();
  const policyMap = new Map(policies.map((p) => [p.data_category, p]));

  const summary = { refresh_tokens_deleted: 0, error_logs_deleted: 0 };

  const tokenPolicy = policyMap.get('refresh_tokens');
  if (tokenPolicy && tokenPolicy.auto_purge) {
    const res = await query(
      'DELETE FROM refresh_tokens WHERE expires_at < DATE_SUB(NOW(), INTERVAL ? DAY)',
      [Number(tokenPolicy.retention_days)]
    );
    summary.refresh_tokens_deleted = res.rowCount;
  }

  const errPolicy = policyMap.get('error_logs');
  if (errPolicy && errPolicy.auto_purge) {
    const res = await query(
      'DELETE FROM error_logs WHERE is_resolved = 1 AND created_at < DATE_SUB(NOW(), INTERVAL ? DAY)',
      [Number(errPolicy.retention_days)]
    );
    summary.error_logs_deleted = res.rowCount;
  }

  return summary;
}

module.exports = {
  STATUTORY_RETENTION_REASON,
  recordConsent,
  withdrawConsent,
  listConsents,
  exportEmployeeData,
  eraseEmployeePii,
  logBreach,
  updateBreachNotification,
  listBreaches,
  listRetentionPolicies,
  enforceRetentionPolicies,
};
