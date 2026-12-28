-- Phase 6: Field-level encryption columns + DPDP compliance tables.

ALTER TABLE employees
  MODIFY COLUMN aadhar_number VARCHAR(255) NULL,
  MODIFY COLUMN pan_number VARCHAR(255) NULL,
  MODIFY COLUMN bank_account_number VARCHAR(255) NULL,
  ADD COLUMN aadhar_hash CHAR(64) NULL,
  ADD COLUMN pan_hash CHAR(64) NULL,
  ADD COLUMN bank_account_hash CHAR(64) NULL,
  ADD COLUMN is_erased TINYINT(1) NOT NULL DEFAULT 0,
  ADD COLUMN erased_at DATETIME NULL;

CREATE INDEX idx_employees_aadhar_hash ON employees(aadhar_hash);
CREATE INDEX idx_employees_pan_hash ON employees(pan_hash);
CREATE INDEX idx_employees_bank_hash ON employees(bank_account_hash);

CREATE TABLE IF NOT EXISTS dpdp_consents (
  id INT AUTO_INCREMENT PRIMARY KEY,
  subject_type ENUM('employee', 'user', 'client_contact') NOT NULL,
  subject_id INT NOT NULL,
  purpose VARCHAR(120) NOT NULL,
  notice_version VARCHAR(32) NOT NULL DEFAULT '1.0',
  consented TINYINT(1) NOT NULL DEFAULT 1,
  consented_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  withdrawn_at DATETIME NULL,
  ip_address VARCHAR(45) NULL,
  metadata_json TEXT NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  INDEX idx_dpdp_consents_subject (subject_type, subject_id),
  INDEX idx_dpdp_consents_purpose (purpose)
);

CREATE TABLE IF NOT EXISTS dpdp_requests (
  id INT AUTO_INCREMENT PRIMARY KEY,
  request_type ENUM('access_export', 'erasure', 'correction', 'withdrawal') NOT NULL,
  subject_type ENUM('employee', 'user', 'client_contact') NOT NULL,
  subject_id INT NOT NULL,
  requested_by INT NULL,
  status ENUM('pending', 'completed', 'partially_retained', 'rejected') NOT NULL DEFAULT 'pending',
  retention_reason TEXT NULL,
  result_summary_json LONGTEXT NULL,
  completed_at DATETIME NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  INDEX idx_dpdp_requests_subject (subject_type, subject_id),
  INDEX idx_dpdp_requests_status (status)
);

CREATE TABLE IF NOT EXISTS dpdp_breach_logs (
  id INT AUTO_INCREMENT PRIMARY KEY,
  severity ENUM('low', 'medium', 'high', 'critical') NOT NULL DEFAULT 'high',
  summary TEXT NOT NULL,
  affected_records_count INT NOT NULL DEFAULT 0,
  detected_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  reported_to_board_at DATETIME NULL,
  reported_to_principals_at DATETIME NULL,
  containment_notes TEXT NULL,
  reported_by INT NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  INDEX idx_dpdp_breach_severity (severity, detected_at)
);

CREATE TABLE IF NOT EXISTS dpdp_retention_policies (
  id INT AUTO_INCREMENT PRIMARY KEY,
  data_category VARCHAR(64) NOT NULL UNIQUE,
  retention_days INT NOT NULL,
  legal_basis VARCHAR(255) NOT NULL,
  auto_purge TINYINT(1) NOT NULL DEFAULT 0,
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
);

-- Allow 'view' and 'export' actions for PII reveal, document download, and backup audits.
ALTER TABLE audit_logs DROP CHECK chk_audit_action;
ALTER TABLE audit_logs ADD CONSTRAINT chk_audit_action CHECK (action IN ('create','update','delete','login','logout','view','export'));

INSERT IGNORE INTO dpdp_retention_policies (data_category, retention_days, legal_basis, auto_purge) VALUES
  ('payroll_tax_records', 2920, 'Income Tax Act / Labour statutes (8 years minimum retention)', 0),
  ('gst_invoices', 2920, 'CGST Act Section 36 (72 months from annual return, 8 years conservative)', 0),
  ('audit_logs', 1825, 'Internal security and statutory audit trail (5 years)', 0),
  ('attendance_logs', 1095, 'Labour register compliance (3 years)', 0),
  ('error_logs', 90, 'Operational diagnostics (resolved logs only)', 1),
  ('refresh_tokens', 30, 'Session hygiene (expired tokens)', 1);
