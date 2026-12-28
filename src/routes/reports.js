const express = require('express');
const router = express.Router();
const { authMiddleware, requirePermission } = require('../middleware/auth');
const core = require('../services/reports/reportsCoreService');
const analytics = require('../services/reports/reportsAnalyticsService');

router.use(authMiddleware);
router.use(requirePermission('view_reports'));

// Core financial reports
router.get('/client-revenue', core.getClientRevenue);
router.get('/monthly-revenue', core.getMonthlyRevenue);
router.get('/expense-summary', core.getExpenseSummary);
router.get('/payroll-summary', core.getPayrollSummary);
router.get('/profit-loss', core.getProfitLoss);
router.get('/outstanding-invoices', core.getOutstandingInvoices);
router.get('/export-excel', core.exportReportsExcel);
router.get('/tds', core.getTdsReport);
router.get('/gst-bifurcation', core.getGstBifurcation);

// Business intelligence & analytics
router.get('/advanced-metrics', analytics.getAdvancedMetrics);
router.get('/alerts', analytics.getAlerts);
router.get('/monthly-trend', analytics.getMonthlyTrend);
router.get('/receivables-aging', analytics.getReceivablesAging);
router.get('/business-analytics', analytics.getBusinessAnalytics);
router.get('/cost-per-guard', analytics.getCostPerGuard);

// Interactive drill-downs
router.get('/drilldown/billed', core.getDrilldownBilled);
router.get('/drilldown/collected', core.getDrilldownCollected);
router.get('/drilldown/pending', core.getDrilldownPending);
router.get('/drilldown/expenses', core.getDrilldownExpenses);
router.get('/drilldown/monthly', core.getDrilldownMonthly);
router.get('/drilldown/revenue', core.getDrilldownRevenue);

module.exports = router;
