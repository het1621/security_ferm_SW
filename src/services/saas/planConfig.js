const GST_RATE_PERCENT = 18;
const HSN_SAC_CODE = '998314'; // Information technology software / SaaS services
const DEFAULT_TRIAL_DAYS = 14;

const PLAN_CATALOG = {
  trial: {
    id: 'trial',
    name: 'Free Trial',
    priceInrMonthly: 0,
    gstRate: GST_RATE_PERCENT,
    hsnSacCode: HSN_SAC_CODE,
    maxUsers: 5,
    maxEmployees: 50,
    trialDays: DEFAULT_TRIAL_DAYS,
    razorpayPlanEnvKey: null,
    public: true,
  },
  starter: {
    id: 'starter',
    name: 'Starter',
    priceInrMonthly: 1999,
    gstRate: GST_RATE_PERCENT,
    hsnSacCode: HSN_SAC_CODE,
    maxUsers: 10,
    maxEmployees: 100,
    razorpayPlanEnvKey: 'RAZORPAY_PLAN_STARTER',
    public: true,
  },
  growth: {
    id: 'growth',
    name: 'Growth',
    priceInrMonthly: 4999,
    gstRate: GST_RATE_PERCENT,
    hsnSacCode: HSN_SAC_CODE,
    maxUsers: 30,
    maxEmployees: 500,
    razorpayPlanEnvKey: 'RAZORPAY_PLAN_GROWTH',
    public: true,
  },
  enterprise: {
    id: 'enterprise',
    name: 'Enterprise',
    priceInrMonthly: 12999,
    gstRate: GST_RATE_PERCENT,
    hsnSacCode: HSN_SAC_CODE,
    maxUsers: 1000,
    maxEmployees: 20000,
    razorpayPlanEnvKey: 'RAZORPAY_PLAN_ENTERPRISE',
    public: true,
  },
};

function getPlan(planId) {
  const key = typeof planId === 'string' ? planId.trim().toLowerCase() : 'trial';
  const plan = PLAN_CATALOG[key];
  if (!plan) return null;
  return {
    ...plan,
    razorpayPlanId: plan.razorpayPlanEnvKey ? (process.env[plan.razorpayPlanEnvKey] || null) : null,
  };
}

function listPublicPlans() {
  return Object.keys(PLAN_CATALOG)
    .filter((id) => PLAN_CATALOG[id].public)
    .map((id) => {
      const plan = getPlan(id);
      const gstAmount = Math.round(plan.priceInrMonthly * (plan.gstRate / 100) * 100) / 100;
      return {
        id: plan.id,
        name: plan.name,
        price_inr_monthly: plan.priceInrMonthly,
        gst_rate: plan.gstRate,
        gst_amount: gstAmount,
        total_inr_monthly: plan.priceInrMonthly + gstAmount,
        hsn_sac_code: plan.hsnSacCode,
        max_users: plan.maxUsers,
        max_employees: plan.maxEmployees,
        trial_days: plan.trialDays || 0,
      };
    });
}

module.exports = {
  GST_RATE_PERCENT,
  HSN_SAC_CODE,
  DEFAULT_TRIAL_DAYS,
  PLAN_CATALOG,
  getPlan,
  listPublicPlans,
};
