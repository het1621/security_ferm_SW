const express = require('express');
const router = express.Router();
const { authMiddleware, requirePermission } = require('../middleware/auth');
const { isMultiTenantEnabled } = require('../tenancy/tenantContext');
const { listPublicPlans } = require('../services/saas/planConfig');
const {
  verifyPaymentSignature,
  getTenantEntitlements,
  createRazorpaySubscription,
  handleRazorpayWebhook,
  listBillingEvents,
} = require('../services/saas/billingService');
const { masterQuery } = require('../database/masterConnection');
const { invalidateTenantCache } = require('../tenancy/tenantPoolManager');
const logger = require('../utils/logger');

// POST /api/billing/webhook — public endpoint verified strictly by Razorpay HMAC signature
router.post('/webhook', async (req, res) => {
  if (!isMultiTenantEnabled()) {
    return res.status(503).json({ success: false, message: 'Billing webhooks require MULTI_TENANT=true' });
  }
  try {
    const rawBody = req.rawBody || Buffer.from(JSON.stringify(req.body || {}), 'utf8');
    const signature = req.get('x-razorpay-signature');
    const eventIdHeader = req.get('x-razorpay-event-id');

    const outcome = await handleRazorpayWebhook({ rawBody, signature, eventIdHeader });
    res.json({ success: true, data: outcome });
  } catch (err) {
    if (err.statusCode) {
      return res.status(err.statusCode).json({
        success: false,
        errorCode: err.errorCode || 'WEBHOOK_ERROR',
        message: err.message,
      });
    }
    logger.error('Razorpay webhook error:', err.message);
    res.status(500).json({ success: false, message: 'Webhook processing failed' });
  }
});

// Protected subscription endpoints
router.use(authMiddleware);
router.use(requirePermission('manage_settings'));

function requireTenantBilling(req, res, next) {
  if (!isMultiTenantEnabled() || !req.user?.companyId) {
    return res.status(503).json({
      success: false,
      errorCode: 'BILLING_DISABLED',
      message: 'Subscription billing is only active in multi-tenant SaaS mode.',
    });
  }
  return next();
}

// GET /api/billing/subscription
router.get('/subscription', requireTenantBilling, async (req, res) => {
  try {
    const entitlements = await getTenantEntitlements(req.user.companyId);
    res.json({
      success: true,
      data: {
        entitlements,
        plans: listPublicPlans(),
      },
    });
  } catch (err) {
    logger.error('Get subscription failed:', err.message);
    res.status(500).json({ success: false, message: 'Failed to load subscription details' });
  }
});

// POST /api/billing/subscribe
router.post('/subscribe', requireTenantBilling, async (req, res) => {
  try {
    const { plan_id } = req.body || {};
    const checkout = await createRazorpaySubscription({
      companyId: req.user.companyId,
      planId: plan_id,
    });
    res.status(201).json({ success: true, data: checkout });
  } catch (err) {
    if (err.statusCode) {
      return res.status(err.statusCode).json({
        success: false,
        errorCode: err.errorCode || 'BILLING_ERROR',
        message: err.message,
      });
    }
    logger.error('Create subscription failed:', err.message);
    res.status(500).json({ success: false, message: 'Failed to initiate subscription' });
  }
});

// POST /api/billing/verify — verifies client Razorpay checkout signature
router.post('/verify', requireTenantBilling, async (req, res) => {
  try {
    const { razorpay_subscription_id, razorpay_payment_id, razorpay_signature } = req.body || {};
    if (!razorpay_subscription_id || !razorpay_payment_id || !razorpay_signature) {
      return res.status(400).json({ success: false, message: 'Missing Razorpay verification fields' });
    }
    const valid = verifyPaymentSignature({
      subscriptionId: razorpay_subscription_id,
      paymentId: razorpay_payment_id,
      signature: razorpay_signature,
    });
    if (!valid) {
      return res.status(401).json({ success: false, errorCode: 'INVALID_SIGNATURE', message: 'Payment signature verification failed' });
    }

    const subUpdate = await masterQuery(
      `UPDATE subscriptions SET status = 'active', updated_at = CURRENT_TIMESTAMP
       WHERE company_id = ? AND provider_subscription_id = ?`,
      [req.user.companyId, razorpay_subscription_id]
    );
    if (subUpdate.rowCount === 0) {
      return res.status(404).json({
        success: false,
        errorCode: 'SUBSCRIPTION_NOT_FOUND',
        message: 'Subscription does not belong to this workspace.',
      });
    }
    await masterQuery(
      "UPDATE companies SET status = 'active', updated_at = CURRENT_TIMESTAMP WHERE id = ?",
      [req.user.companyId]
    );
    invalidateTenantCache(req.user.companyId);

    res.json({ success: true, message: 'Subscription verified and activated.' });
  } catch (err) {
    logger.error('Verify subscription failed:', err.message);
    res.status(500).json({ success: false, message: 'Failed to verify payment' });
  }
});

// GET /api/billing/invoices
router.get('/invoices', requireTenantBilling, async (req, res) => {
  try {
    const events = await listBillingEvents(req.user.companyId);
    res.json({ success: true, data: events });
  } catch (err) {
    logger.error('List billing events failed:', err.message);
    res.status(500).json({ success: false, message: 'Failed to load billing history' });
  }
});

module.exports = router;
