# Personal Data Breach Response Runbook (DPDP Act, 2023)

> **Legal Note**: Have Indian legal counsel review final privacy notices, Terms of Service, Data Processing Agreements, and statutory notification timelines under the Digital Personal Data Protection Act, 2023 and applicable rules.

## 1. Detection & Containment (0–2 hours)

1. Identify affected tenant(s) via structured log tags (`company_id`, `request_id`).
2. Revoke compromised credentials:
   - Rotate `JWT_SECRET` (or bump `users.token_version` for affected accounts).
   - Rotate compromised DB, SMTP, Razorpay, or encryption keys (`DATA_ENCRYPTION_KEY_VERSION` rotation supported via `DATA_ENCRYPTION_KEYS_JSON`).
3. Suspend affected accounts or API ingress if active exfiltration is ongoing.
4. Preserve audit logs, `financial_audit_events`, and reverse-proxy logs (read-only copy).

## 2. Logging & Impact Assessment (2–6 hours)

1. Record the incident in the tenant breach register via `POST /api/dpdp/breaches` (admin only):
   - Severity (`low`, `medium`, `high`, `critical`)
   - Summary of what happened and affected data categories (Aadhaar/PAN/bank/payroll/invoices)
   - Estimated `affected_records_count`
   - Containment actions taken
2. Determine whether encrypted fields (AES-256-GCM) or keys were exposed.

## 3. Statutory Notification

1. Notify the **Data Protection Board of India (DPB)** and affected **Data Principals** in accordance with DPDP rules and legal counsel guidance.
2. Record timestamps using `PATCH /api/dpdp/breaches/:id` (`reported_to_board: true`, `reported_to_principals: true`).

## 4. Recovery & Post-Incident Verification

1. Run backup restore verification drill (`npm run backup:drill`) before declaring recovery complete.
2. Backfill/re-encrypt affected fields under a new key version if a key was compromised (`src/database/encryptExistingPii.js`).
3. Document root cause, remediation PR, and follow-up controls in the breach record's `containment_notes`.
