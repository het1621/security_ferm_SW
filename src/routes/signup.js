const express = require('express');
const rateLimit = require('express-rate-limit');
const router = express.Router();
const { isMultiTenantEnabled } = require('../tenancy/tenantContext');
const { listPublicPlans } = require('../services/saas/planConfig');
const {
  checkSlugAvailability,
  registerCompany,
  verifyCompanyEmail,
} = require('../services/saas/onboardingService');
const logger = require('../utils/logger');

const signupLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  max: 10,
  message: { success: false, message: 'Too many signup attempts. Please try again later.' },
  standardHeaders: true,
  legacyHeaders: false,
});

function requireSaaSMode(req, res, next) {
  if (!isMultiTenantEnabled()) {
    return res.status(503).json({
      success: false,
      errorCode: 'SAAS_MODE_DISABLED',
      message: 'Company self-signup is only available when MULTI_TENANT=true.',
    });
  }
  return next();
}

// GET /api/saas/plans — public pricing catalog with GST metadata
router.get('/plans', (req, res) => {
  res.json({ success: true, data: listPublicPlans() });
});

// GET /api/saas/slug-availability/:slug
router.get('/slug-availability/:slug', requireSaaSMode, async (req, res) => {
  try {
    const result = await checkSlugAvailability(req.params.slug);
    res.json({ success: true, data: result });
  } catch (err) {
    logger.error('Slug availability check failed:', err.message);
    res.status(500).json({ success: false, message: 'Failed to check workspace name' });
  }
});

// POST /api/saas/signup — provisions isolated company database + admin user
router.post('/signup', requireSaaSMode, signupLimiter, async (req, res) => {
  try {
    const {
      company_name,
      slug,
      admin_name,
      email,
      password,
      phone,
      gst_number,
      plan_id,
    } = req.body || {};

    const result = await registerCompany({
      companyName: company_name,
      slug,
      adminName: admin_name,
      email,
      password,
      phone,
      gstNumber: gst_number,
      planId: plan_id || 'trial',
    });

    res.status(201).json({
      success: true,
      message: 'Workspace created successfully.',
      data: result,
    });
  } catch (err) {
    if (err.statusCode) {
      return res.status(err.statusCode).json({
        success: false,
        errorCode: err.errorCode || 'SIGNUP_ERROR',
        message: err.message,
      });
    }
    logger.error('Company signup failed:', err.message);
    res.status(500).json({ success: false, message: 'Failed to create workspace' });
  }
});

// GET /api/saas/verify-email/:token
router.get('/verify-email/:token', requireSaaSMode, async (req, res) => {
  try {
    const result = await verifyCompanyEmail(req.params.token);
    res.json({ success: true, data: result, message: 'Email verified successfully.' });
  } catch (err) {
    if (err.statusCode) {
      return res.status(err.statusCode).json({
        success: false,
        errorCode: err.errorCode || 'VERIFICATION_ERROR',
        message: err.message,
      });
    }
    logger.error('Email verification failed:', err.message);
    res.status(500).json({ success: false, message: 'Failed to verify email' });
  }
});

module.exports = router;
