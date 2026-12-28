const crypto = require('crypto');
const bcrypt = require('bcryptjs');
const logger = require('../../utils/logger');
const { sendEmail } = require('../../utils/email');
const {
  masterQuery,
  withMasterTransaction,
  syncUserDirectoryEntry,
} = require('../../database/masterConnection');
const { provisionTenantDatabase } = require('../../database/multiTenantMigrator');
const {
  normalizeSlug,
  assertValidDbName,
  runWithTenant,
} = require('../../tenancy/tenantContext');
const { buildTenantContext, invalidateTenantCache } = require('../../tenancy/tenantPoolManager');
const { RESERVED_SUBDOMAINS } = require('../../middleware/tenantResolver');
const { query } = require('../../database/connection');
const { getPlan, DEFAULT_TRIAL_DAYS } = require('./planConfig');

function makeHttpError(statusCode, errorCode, message) {
  const err = new Error(message);
  err.statusCode = statusCode;
  err.errorCode = errorCode;
  return err;
}

function buildTenantDbName(companyId, slug) {
  const sanitizedSlug = String(slug).toLowerCase().replace(/[^a-z0-9]/g, '_').replace(/_+/g, '_').replace(/^_|_$/g, '');
  const prefix = `sf_t_${companyId}_`;
  const maxSlugLen = 63 - prefix.length;
  const candidate = `${prefix}${sanitizedSlug.slice(0, maxSlugLen)}`.replace(/_$/, '');
  return assertValidDbName(candidate);
}

async function checkSlugAvailability(rawSlug) {
  const slug = normalizeSlug(rawSlug);
  if (!slug) {
    return { available: false, reason: 'invalid_format', message: 'Use lowercase letters, numbers, and hyphens only (2–63 chars).' };
  }
  if (RESERVED_SUBDOMAINS.has(slug)) {
    return { available: false, reason: 'reserved', message: 'This workspace name is reserved.' };
  }
  const existing = await masterQuery(
    'SELECT id FROM companies WHERE slug = ? OR subdomain = ? LIMIT 1',
    [slug, slug]
  );
  if (existing.rows.length > 0) {
    return { available: false, reason: 'taken', message: 'This workspace name is already taken.' };
  }
  return { available: true, slug };
}

/**
 * Registers a company in saas_master, provisions its isolated MySQL database,
 * creates the initial admin user, seeds default agency settings, and issues
 * an email verification token.
 */
async function registerCompany({
  companyName,
  slug: rawSlug,
  adminName,
  email,
  password,
  phone = null,
  gstNumber = null,
  planId = 'trial',
}) {
  const cleanName = typeof companyName === 'string' ? companyName.trim() : '';
  const cleanAdminName = typeof adminName === 'string' ? adminName.trim() : '';
  const cleanEmail = typeof email === 'string' ? email.trim().toLowerCase() : '';
  const cleanGst = typeof gstNumber === 'string' && gstNumber.trim() ? gstNumber.trim().toUpperCase() : null;
  const cleanPhone = typeof phone === 'string' && phone.trim() ? phone.trim() : null;

  if (cleanName.length < 2) {
    throw makeHttpError(400, 'INVALID_COMPANY_NAME', 'Company name must be at least 2 characters.');
  }
  if (!cleanAdminName) {
    throw makeHttpError(400, 'INVALID_ADMIN_NAME', 'Administrator name is required.');
  }
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
    throw makeHttpError(400, 'INVALID_EMAIL', 'A valid work email is required.');
  }
  if (typeof password !== 'string' || password.length < 8) {
    throw makeHttpError(400, 'WEAK_PASSWORD', 'Password must be at least 8 characters.');
  }

  const slugCheck = await checkSlugAvailability(rawSlug);
  if (!slugCheck.available) {
    const code = slugCheck.reason === 'taken' ? 409 : 400;
    throw makeHttpError(code, 'SLUG_UNAVAILABLE', slugCheck.message);
  }
  const slug = slugCheck.slug;

  const plan = getPlan(planId);
  if (!plan) {
    throw makeHttpError(400, 'INVALID_PLAN', `Unknown plan '${planId}'.`);
  }

  const rawVerifyToken = crypto.randomBytes(32).toString('hex');
  const tokenHash = crypto.createHash('sha256').update(rawVerifyToken).digest('hex');
  const trialEndsAt = new Date(Date.now() + DEFAULT_TRIAL_DAYS * 24 * 60 * 60 * 1000);
  const verifyExpiresAt = new Date(Date.now() + 48 * 60 * 60 * 1000);
  const region = process.env.DEFAULT_TENANT_REGION || 'ap-south-1';

  // Step 1: Reserve company, subscription, and onboarding token in saas_master
  const tempDbName = `sf_tmp_${crypto.randomBytes(8).toString('hex')}`;
  let company;
  try {
    company = await withMasterTransaction(async (tx) => {
      const compIns = await tx.query(
        `INSERT INTO companies (name, slug, subdomain, db_name, status, plan_id, region, contact_email, gst_number)
         VALUES (?, ?, ?, ?, 'provisioning', ?, ?, ?, ?)`,
        [cleanName, slug, slug, tempDbName, plan.id, region, cleanEmail, cleanGst]
      );
      const companyId = compIns.insertId;
      const finalDbName = buildTenantDbName(companyId, slug);

      await tx.query('UPDATE companies SET db_name = ? WHERE id = ?', [finalDbName, companyId]);

      await tx.query(
        `INSERT INTO subscriptions (company_id, provider, plan_id, status, max_users, max_employees, trial_ends_at)
         VALUES (?, 'razorpay', ?, 'trial', ?, ?, ?)`,
        [companyId, plan.id, plan.maxUsers, plan.maxEmployees, trialEndsAt]
      );

      await tx.query(
        `INSERT INTO onboarding_tokens (company_id, token_hash, email, purpose, expires_at)
         VALUES (?, ?, ?, 'verify_email', ?)`,
        [companyId, tokenHash, cleanEmail, verifyExpiresAt]
      );

      return {
        id: companyId,
        name: cleanName,
        slug,
        subdomain: slug,
        db_name: finalDbName,
        status: 'provisioning',
        plan_id: plan.id,
        region,
      };
    });
  } catch (err) {
    if (err.code === 'ER_DUP_ENTRY') {
      throw makeHttpError(409, 'SLUG_UNAVAILABLE', 'This workspace name is already taken.');
    }
    throw err;
  }

  // Step 2: Provision isolated tenant DB + schema + migrations + initial admin
  try {
    await provisionTenantDatabase(company);

    const passwordHash = await bcrypt.hash(password, parseInt(process.env.BCRYPT_ROUNDS, 10) || 12);
    const tenantCtx = await buildTenantContext(company, { allowNonServable: true });

    await runWithTenant(tenantCtx, async () => {
      await query(
        `INSERT INTO users (email, password_hash, full_name, phone, role, is_active, token_version, permissions)
         VALUES (?, ?, ?, ?, 'admin', 1, 0, '[]')`,
        [cleanEmail, passwordHash, cleanAdminName, cleanPhone]
      );

      const initialAgency = {
        agency_name: cleanName,
        agency_email: cleanEmail,
        agency_phone: cleanPhone || '',
        gst_number: cleanGst || '',
      };
      await query(
        `INSERT INTO system_settings (setting_key, setting_value)
         VALUES ('agency_settings', ?)
         ON DUPLICATE KEY UPDATE setting_value = ?, updated_at = CURRENT_TIMESTAMP`,
        [JSON.stringify(initialAgency), JSON.stringify(initialAgency)]
      );
    });

    await syncUserDirectoryEntry(cleanEmail, company.id, true);

    await masterQuery(
      "UPDATE companies SET status = 'pending_verification', updated_at = CURRENT_TIMESTAMP WHERE id = ?",
      [company.id]
    );
    invalidateTenantCache(company.id);

    // Send email verification to the CENTRAL app domain (never the pending_verification
    // tenant subdomain, which tenantResolver blocks until verification completes).
    const baseDomain = (process.env.BASE_DOMAIN || '').trim().replace(/\/+$/, '');
    const centralAppUrl = baseDomain
      ? `https://${baseDomain}`
      : (process.env.FRONTEND_URL || 'http://localhost:5173').trim().replace(/\/+$/, '');
    const workspaceUrl = baseDomain
      ? `https://${slug}.${baseDomain}`
      : centralAppUrl;
    const verifyUrl = `${centralAppUrl}/#/verify-email/${rawVerifyToken}`;

    let emailSent = false;
    try {
      await sendEmail({
        to: cleanEmail,
        subject: `Verify your ${cleanName} workspace`,
        html: `<p>Welcome to SecurManage, ${cleanAdminName}.</p><p>Your workspace <strong>${slug}</strong> is ready. Please verify your email: <a href="${verifyUrl}">Verify email</a></p>`,
        text: `Welcome to SecurManage. Verify your workspace (${slug}) email at: ${verifyUrl}`,
        usePlatformEnvOnly: true,
      });
      emailSent = true;
    } catch (mailErr) {
      logger.warn('Onboarding verification email skipped/failed:', { company_id: company.id, message: mailErr.message });
    }

    logger.info('Provisioned new tenant workspace', {
      company_id: company.id,
      company_slug: slug,
      db_name: company.db_name,
      plan_id: plan.id,
    });

    return {
      company: {
        id: company.id,
        name: cleanName,
        slug,
        subdomain: slug,
        status: 'pending_verification',
        plan_id: plan.id,
        region,
        trial_ends_at: trialEndsAt.toISOString(),
        workspace_url: workspaceUrl,
      },
      email_sent: emailSent,
      verification_required: true,
    };
  } catch (err) {
    logger.error('Tenant provisioning failed; marking company deleted:', {
      company_id: company.id,
      slug,
      message: err.message,
    });
    try {
      await masterQuery("UPDATE companies SET status = 'deleted' WHERE id = ?", [company.id]);
      invalidateTenantCache(company.id);
    } catch (_) {}
    throw makeHttpError(500, 'PROVISIONING_FAILED', 'Failed to provision workspace. Please try again.');
  }
}

async function verifyCompanyEmail(rawToken) {
  if (typeof rawToken !== 'string' || rawToken.trim().length < 16) {
    throw makeHttpError(400, 'INVALID_TOKEN', 'Verification token is invalid.');
  }
  const tokenHash = crypto.createHash('sha256').update(rawToken.trim()).digest('hex');

  return withMasterTransaction(async (tx) => {
    const res = await tx.query(
      `SELECT id, company_id, email, used_at, expires_at
       FROM onboarding_tokens
       WHERE token_hash = ? AND purpose = 'verify_email'
       FOR UPDATE`,
      [tokenHash]
    );
    if (res.rows.length === 0) {
      throw makeHttpError(400, 'INVALID_TOKEN', 'Verification token is invalid.');
    }
    const row = res.rows[0];
    if (row.used_at) {
      return { already_verified: true, company_id: row.company_id };
    }
    if (new Date(row.expires_at).getTime() < Date.now()) {
      throw makeHttpError(400, 'TOKEN_EXPIRED', 'Verification link has expired.');
    }

    await tx.query('UPDATE onboarding_tokens SET used_at = CURRENT_TIMESTAMP WHERE id = ?', [row.id]);
    await tx.query(
      `UPDATE companies
       SET status = CASE WHEN status IN ('provisioning', 'pending_verification') THEN 'trial' ELSE status END,
           updated_at = CURRENT_TIMESTAMP
       WHERE id = ?`,
      [row.company_id]
    );
    invalidateTenantCache(row.company_id);

    return { verified: true, company_id: row.company_id, email: row.email };
  });
}

module.exports = {
  buildTenantDbName,
  checkSlugAvailability,
  registerCompany,
  verifyCompanyEmail,
};
