const crypto = require('crypto');

describe('Phase 5 Web-Ready SaaS: Plans, Onboarding, Razorpay Billing & Entitlements', () => {
  const ORIGINAL_ENV = { ...process.env };

  afterEach(() => {
    process.env = { ...ORIGINAL_ENV };
    jest.resetModules();
  });

  test('planConfig exposes public GST-inclusive plans and HSN/SAC 998314', () => {
    const { listPublicPlans, getPlan } = require('../../src/services/saas/planConfig');
    const plans = listPublicPlans();
    expect(plans.map((p) => p.id)).toEqual(['trial', 'starter', 'growth', 'enterprise']);

    const starter = plans.find((p) => p.id === 'starter');
    expect(starter.gst_rate).toBe(18);
    expect(starter.hsn_sac_code).toBe('998314');
    expect(starter.total_inr_monthly).toBeCloseTo(starter.price_inr_monthly * 1.18, 2);
    expect(getPlan('nonexistent')).toBeNull();
  });

  test('buildTenantDbName produces safe MySQL identifiers <= 63 chars', () => {
    const { buildTenantDbName } = require('../../src/services/saas/onboardingService');
    const name1 = buildTenantDbName(42, 'acme-security');
    expect(name1).toBe('sf_t_42_acme_security');

    const longSlug = 'a'.repeat(80);
    const name2 = buildTenantDbName(7, longSlug);
    expect(name2.length).toBeLessThanOrEqual(63);
    expect(name2).toMatch(/^[a-z][a-z0-9_]{2,62}$/);
  });

  test('Razorpay webhook and payment signature verification use timing-safe HMAC', () => {
    const { verifyWebhookSignature, verifyPaymentSignature } = require('../../src/services/saas/billingService');
    const secret = 'rzp_whsec_test_secret_123';
    const rawBody = Buffer.from(JSON.stringify({ event: 'subscription.charged', payload: {} }));
    const goodSig = crypto.createHmac('sha256', secret).update(rawBody).digest('hex');

    expect(verifyWebhookSignature(rawBody, goodSig, secret)).toBe(true);
    expect(verifyWebhookSignature(rawBody, '00'.repeat(32), secret)).toBe(false);
    expect(verifyWebhookSignature(rawBody, '', secret)).toBe(false);

    const keySecret = 'rzp_key_secret_456';
    const goodPaySig = crypto
      .createHmac('sha256', keySecret)
      .update('pay_123|sub_456')
      .digest('hex');
    expect(
      verifyPaymentSignature({
        subscriptionId: 'sub_456',
        paymentId: 'pay_123',
        signature: goodPaySig,
        keySecret,
      })
    ).toBe(true);
    expect(
      verifyPaymentSignature({
        subscriptionId: 'sub_456',
        paymentId: 'pay_tampered',
        signature: goodPaySig,
        keySecret,
      })
    ).toBe(false);
  });

  test('handleRazorpayWebhook rejects invalid signature with 401 before touching DB', async () => {
    process.env.RAZORPAY_WEBHOOK_SECRET = 'whsec_phase5_unit';
    const { handleRazorpayWebhook } = require('../../src/services/saas/billingService');
    await expect(
      handleRazorpayWebhook({
        rawBody: Buffer.from('{"event":"subscription.activated"}'),
        signature: 'bad-signature',
      })
    ).rejects.toMatchObject({ statusCode: 401, errorCode: 'INVALID_SIGNATURE' });
  });

  test('requirePlanLimit blocks inactive subscriptions and enforces max_employees quota', async () => {
    process.env.MULTI_TENANT = 'true';

    const mockEntitlements = {
      company_id: 5,
      company_status: 'active',
      subscription_status: 'active',
      plan_name: 'Free Trial',
      max_users: 5,
      max_employees: 2,
    };

    jest.doMock('../../src/services/saas/billingService', () => ({
      getTenantEntitlements: jest.fn(async () => mockEntitlements),
    }));
    jest.doMock('../../src/database/connection', () => ({
      query: jest.fn(async () => ({ rows: [{ cnt: 2 }], rowCount: 1, insertId: 0 })),
    }));

    const { requirePlanLimit } = require('../../src/middleware/entitlements');
    const makeRes = () => ({
      statusCode: 200,
      body: null,
      status(code) { this.statusCode = code; return this; },
      json(payload) { this.body = payload; return this; },
    });

    // At employee quota (2/2) -> 402 PLAN_LIMIT_REACHED
    const res1 = makeRes();
    const next1 = jest.fn();
    await requirePlanLimit('employees')({ user: { companyId: 5 } }, res1, next1);
    expect(res1.statusCode).toBe(402);
    expect(res1.body.errorCode).toBe('PLAN_LIMIT_REACHED');
    expect(next1).not.toHaveBeenCalled();

    // Suspended company -> 402 SUBSCRIPTION_INACTIVE
    mockEntitlements.company_status = 'suspended';
    const res2 = makeRes();
    const next2 = jest.fn();
    await requirePlanLimit('employees')({ user: { companyId: 5 } }, res2, next2);
    expect(res2.statusCode).toBe(402);
    expect(res2.body.errorCode).toBe('SUBSCRIPTION_INACTIVE');
    expect(next2).not.toHaveBeenCalled();
  });
});
