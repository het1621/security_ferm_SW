const crypto = require('crypto');
const logger = require('../../utils/logger');
const { masterQuery, withMasterTransaction } = require('../../database/masterConnection');
const { invalidateTenantCache } = require('../../tenancy/tenantPoolManager');
const { getPlan, GST_RATE_PERCENT, HSN_SAC_CODE } = require('./planConfig');

function makeHttpError(statusCode, errorCode, message) {
  const err = new Error(message);
  err.statusCode = statusCode;
  err.errorCode = errorCode;
  return err;
}

function safeHexEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || !a || !b) return false;
  const bufA = Buffer.from(a.trim().toLowerCase(), 'utf8');
  const bufB = Buffer.from(b.trim().toLowerCase(), 'utf8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

function verifyWebhookSignature(rawBody, signature, secret = process.env.RAZORPAY_WEBHOOK_SECRET) {
  if (!secret || !signature || !rawBody) return false;
  const payload = Buffer.isBuffer(rawBody) ? rawBody : Buffer.from(String(rawBody), 'utf8');
  const expected = crypto.createHmac('sha256', secret).update(payload).digest('hex');
  return safeHexEqual(expected, signature);
}

function verifyPaymentSignature({
  subscriptionId,
  paymentId,
  signature,
  keySecret = process.env.RAZORPAY_KEY_SECRET,
}) {
  if (!keySecret || !subscriptionId || !paymentId || !signature) return false;
  const expected = crypto
    .createHmac('sha256', keySecret)
    .update(`${paymentId}|${subscriptionId}`)
    .digest('hex');
  return safeHexEqual(expected, signature);
}

async function getTenantEntitlements(companyId) {
  const res = await masterQuery(
    `SELECT s.*, c.name AS company_name, c.slug, c.status AS company_status, c.gst_number
     FROM companies c
     LEFT JOIN subscriptions s ON s.company_id = c.id
     WHERE c.id = ?
     ORDER BY s.id DESC
     LIMIT 1`,
    [companyId]
  );
  if (res.rows.length === 0) return null;
  const row = res.rows[0];
  const plan = getPlan(row.plan_id || 'trial');

  return {
    company_id: Number(companyId),
    company_name: row.company_name,
    company_slug: row.slug,
    company_status: row.company_status,
    plan_id: row.plan_id || 'trial',
    plan_name: plan?.name || 'Free Trial',
    subscription_status: row.status || 'trial',
    provider: row.provider || 'razorpay',
    provider_subscription_id: row.provider_subscription_id || null,
    max_users: Number(row.max_users || plan?.maxUsers || 5),
    max_employees: Number(row.max_employees || plan?.maxEmployees || 50),
    trial_ends_at: row.trial_ends_at || null,
    current_period_start: row.current_period_start || null,
    current_period_end: row.current_period_end || null,
    gst_metadata: {
      customer_gstin: row.gst_number || null,
      supplier_gstin: process.env.SAAS_SUPPLIER_GSTIN || null,
      gst_rate: GST_RATE_PERCENT,
      hsn_sac_code: HSN_SAC_CODE,
    },
  };
}

async function createRazorpaySubscription({ companyId, planId }) {
  const keyId = process.env.RAZORPAY_KEY_ID;
  const keySecret = process.env.RAZORPAY_KEY_SECRET;
  const plan = getPlan(planId);

  if (!plan || plan.id === 'trial') {
    throw makeHttpError(400, 'INVALID_PLAN', 'Please select a paid subscription plan (starter, growth, or enterprise).');
  }
  if (!keyId || !keySecret || !plan.razorpayPlanId) {
    throw makeHttpError(
      503,
      'BILLING_NOT_CONFIGURED',
      'Razorpay live credentials or plan ID are not configured on this server.'
    );
  }

  const companyRes = await masterQuery('SELECT id, name, slug, contact_email, gst_number FROM companies WHERE id = ?', [companyId]);
  if (companyRes.rows.length === 0) {
    throw makeHttpError(404, 'COMPANY_NOT_FOUND', 'Company not found.');
  }
  const company = companyRes.rows[0];

  const authHeader = `Basic ${Buffer.from(`${keyId}:${keySecret}`).toString('base64')}`;
  const response = await fetch('https://api.razorpay.com/v1/subscriptions', {
    method: 'POST',
    headers: {
      Authorization: authHeader,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      plan_id: plan.razorpayPlanId,
      total_count: 120,
      customer_notify: 1,
      notes: {
        company_id: String(company.id),
        company_slug: company.slug,
        plan_id: plan.id,
        gst_number: company.gst_number || '',
        hsn_sac_code: HSN_SAC_CODE,
      },
    }),
  });

  const payload = await response.json();
  if (!response.ok || !payload.id) {
    logger.error('Razorpay subscription creation failed:', { company_id: companyId, status: response.status, payload });
    throw makeHttpError(502, 'RAZORPAY_ERROR', payload?.error?.description || 'Failed to create Razorpay subscription.');
  }

  await masterQuery(
    `INSERT INTO subscriptions (company_id, provider, provider_subscription_id, plan_id, status, max_users, max_employees)
     VALUES (?, 'razorpay', ?, ?, 'trial', ?, ?)
     ON DUPLICATE KEY UPDATE
       provider_subscription_id = VALUES(provider_subscription_id),
       plan_id = VALUES(plan_id),
       max_users = VALUES(max_users),
       max_employees = VALUES(max_employees),
       updated_at = CURRENT_TIMESTAMP`,
    [companyId, payload.id, plan.id, plan.maxUsers, plan.maxEmployees]
  );

  return {
    subscription_id: payload.id,
    razorpay_key_id: keyId,
    plan_id: plan.id,
    plan_name: plan.name,
    amount_inr_monthly: plan.priceInrMonthly,
    gst_rate: GST_RATE_PERCENT,
    hsn_sac_code: HSN_SAC_CODE,
  };
}

const EVENT_STATUS_MAP = {
  'subscription.activated': { sub: 'active', company: 'active' },
  'subscription.charged': { sub: 'active', company: 'active' },
  'subscription.authenticated': { sub: 'active', company: 'active' },
  'subscription.pending': { sub: 'past_due', company: 'past_due' },
  'subscription.halted': { sub: 'halted', company: 'suspended' },
  'subscription.cancelled': { sub: 'cancelled', company: 'suspended' },
  'subscription.completed': { sub: 'expired', company: 'suspended' },
};

async function handleRazorpayWebhook({ rawBody, signature, eventIdHeader }) {
  if (!process.env.RAZORPAY_WEBHOOK_SECRET) {
    throw makeHttpError(503, 'WEBHOOK_NOT_CONFIGURED', 'Razorpay webhook secret is not configured.');
  }
  if (!verifyWebhookSignature(rawBody, signature)) {
    throw makeHttpError(401, 'INVALID_SIGNATURE', 'Invalid Razorpay webhook signature.');
  }

  let event;
  try {
    event = JSON.parse(Buffer.isBuffer(rawBody) ? rawBody.toString('utf8') : String(rawBody));
  } catch {
    throw makeHttpError(400, 'INVALID_PAYLOAD', 'Webhook body must be valid JSON.');
  }

  const eventType = event?.event || 'unknown';
  const subEntity = event?.payload?.subscription?.entity || {};
  const providerSubId = subEntity.id || null;
  const fallbackEventId = crypto
    .createHash('sha256')
    .update(Buffer.isBuffer(rawBody) ? rawBody : String(rawBody))
    .digest('hex');
  const eventId = (typeof eventIdHeader === 'string' && eventIdHeader.trim()) || event?.id || fallbackEventId;

  return withMasterTransaction(async (tx) => {
    const existing = await tx.query(
      'SELECT id FROM billing_events WHERE event_id = ? LIMIT 1',
      [eventId]
    );
    if (existing.rows.length > 0) {
      return { deduplicated: true, event_id: eventId, event_type: eventType };
    }

    let companyId = subEntity?.notes?.company_id ? Number(subEntity.notes.company_id) : null;
    if (!companyId && providerSubId) {
      const subRow = await tx.query(
        'SELECT company_id FROM subscriptions WHERE provider_subscription_id = ? LIMIT 1',
        [providerSubId]
      );
      if (subRow.rows.length > 0) {
        companyId = Number(subRow.rows[0].company_id);
      }
    }

    await tx.query(
      `INSERT INTO billing_events (company_id, provider, event_id, event_type, payload_json, processed_at)
       VALUES (?, 'razorpay', ?, ?, ?, CURRENT_TIMESTAMP)`,
      [companyId, eventId, eventType, JSON.stringify(event)]
    );

    const statusTransition = EVENT_STATUS_MAP[eventType];
    if (statusTransition && companyId) {
      const periodStart = subEntity.current_start ? new Date(subEntity.current_start * 1000) : null;
      const periodEnd = subEntity.current_end ? new Date(subEntity.current_end * 1000) : null;
      const plan = subEntity?.notes?.plan_id ? getPlan(subEntity.notes.plan_id) : null;

      await tx.query(
        `UPDATE subscriptions
         SET status = ?,
             provider_subscription_id = COALESCE(?, provider_subscription_id),
             plan_id = COALESCE(?, plan_id),
             max_users = COALESCE(?, max_users),
             max_employees = COALESCE(?, max_employees),
             current_period_start = COALESCE(?, current_period_start),
             current_period_end = COALESCE(?, current_period_end),
             updated_at = CURRENT_TIMESTAMP
         WHERE company_id = ?`,
        [
          statusTransition.sub,
          providerSubId,
          plan?.id || null,
          plan?.maxUsers || null,
          plan?.maxEmployees || null,
          periodStart,
          periodEnd,
          companyId,
        ]
      );

      await tx.query(
        'UPDATE companies SET status = ?, plan_id = COALESCE(?, plan_id), updated_at = CURRENT_TIMESTAMP WHERE id = ?',
        [statusTransition.company, plan?.id || null, companyId]
      );
      invalidateTenantCache(companyId);
    }

    return { deduplicated: false, event_id: eventId, event_type: eventType, company_id: companyId };
  });
}

async function listBillingEvents(companyId) {
  const res = await masterQuery(
    `SELECT id, event_id, event_type, processed_at, created_at
     FROM billing_events
     WHERE company_id = ?
     ORDER BY created_at DESC
     LIMIT 50`,
    [companyId]
  );
  return res.rows;
}

module.exports = {
  verifyWebhookSignature,
  verifyPaymentSignature,
  getTenantEntitlements,
  createRazorpaySubscription,
  handleRazorpayWebhook,
  listBillingEvents,
};
