# India-Region Production Deployment Guide

Deploy **SecurManage SaaS** in India so Indian employee PII, Aadhaar/PAN, payroll, and GST records stay within Indian data residency regions.

## 1. Recommended Regions & Infrastructure

- **AWS Mumbai (`ap-south-1`)** or **DigitalOcean Bengaluru (`BLR1`)**
- Managed **MySQL 8.4** (private VPC subnet, automated backups, encryption at rest via KMS)
- Object storage for encrypted backups & private docs (future S3/Spaces bucket in the same India region)
- Wildcard DNS record: `*.app.yourdomain.in` → load balancer / proxy IP

## 2. Database Privilege Separation

Create **three separate MySQL accounts** (never use `root` at runtime):

1. `saas_master_app` — `SELECT, INSERT, UPDATE, DELETE` on `saas_master.*` only.
2. `saas_tenant_app` — DML-only privileges scoped to tenant databases (`sf_t_%`).
3. `saas_provisioner` — `CREATE, ALTER, INDEX, REFERENCES, SELECT, INSERT, UPDATE, DELETE, DROP` on `sf_t_%` (and `CREATE` for new tenant DBs), referenced solely via `PROVISIONER_DB_*` during onboarding/migrations/restore drills.

## 3. Required Environment Variables

Set in your secret manager (AWS Secrets Manager / SSM / Doppler) or `.env` (never committed):

- `NODE_ENV=production`, `TRUST_PROXY=true`, `MULTI_TENANT=true`
- `BASE_DOMAIN=app.yourdomain.in`, `ALLOWED_ORIGINS=https://app.yourdomain.in`
- `JWT_SECRET` (minimum 48 random bytes)
- `MASTER_DB_*`, `TENANT_DB_*`, and `PROVISIONER_DB_*` credentials
- `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET`, `RAZORPAY_WEBHOOK_SECRET`
- `RAZORPAY_PLAN_STARTER`, `RAZORPAY_PLAN_GROWTH`, `RAZORPAY_PLAN_ENTERPRISE`
- `SAAS_SUPPLIER_GSTIN` (your GSTIN for HSN/SAC `998314` SaaS tax invoices)
- `SMTP_*` for onboarding email verification and invoice delivery
- `PRIVATE_UPLOAD_DIR`, `PUBLIC_ASSETS_DIR`, `BACKUPS_DIR` outside web root

## 4. TLS & Wildcard Subdomains

- Option A: Terminate wildcard TLS (`*.app.yourdomain.in`) at **AWS ACM + ALB** or **Cloudflare**, forwarding `Host` and `X-Forwarded-Proto: https` to port `3000`.
- Option B: Use [Caddyfile](./Caddyfile) with a DNS-01 challenge plugin or [nginx.conf](./nginx.conf) with Certbot DNS validation.

## 5. Razorpay Webhook Setup

Configure a live webhook in the Razorpay Dashboard pointing to:

```text
https://app.yourdomain.in/api/billing/webhook
```

Enable events: `subscription.activated`, `subscription.charged`, `subscription.authenticated`, `subscription.pending`, `subscription.halted`, `subscription.cancelled`, `subscription.completed`.

## 6. First Boot, Migrations & Existing PII Backfill

```bash
# 1. Start stack
docker compose up -d --build

# 2. Run pending schema migrations across all active tenant DBs (uses PROVISIONER_DB_*)
docker compose exec api npm run migrate:tenants
```

### Existing Employee PII Encryption Backfill

Schema migration `024_dpdp_and_field_encryption.sql` widens the columns and adds blind-index columns, but does **not** automatically rewrite legacy plaintext rows. For every existing tenant database that may hold pre-encryption Aadhaar, PAN, or bank account numbers:

```bash
# 1. Preview how many records need encryption (no writes)
docker compose exec api node src/database/encryptExistingPii.js --company-id=1 --dry-run

# 2. After taking and verifying a backup of the tenant DB, run the resumable backfill
docker compose exec api node src/database/encryptExistingPii.js --company-id=1 --backup-confirmed
```

Confirm the JSON summary reports `"status": "completed"` and `"plaintextRemaining": 0` for every tenant before opening traffic. Omit `--company-id` in single-tenant deployments.

## 7. External Owner Actions Before Go-Live

- Obtain **Chartered Accountant sign-off** on FY tax/PF/ESI/PT/gratuity configs (`statutoryConfig.js`).
- Complete **Razorpay KYC** and create live subscription plans matching `planConfig.js`.
- Complete **legal review** of DPDP privacy notice, Terms of Service, and data retention schedule.
- Test backup restoration against a throwaway DB (`npm run backup:drill -- --company-id=1`).
