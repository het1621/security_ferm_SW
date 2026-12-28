const cron = require('node-cron');
const logger = require('./logger');
const backupService = require('../services/backupService');
const { runForEachActiveTenant } = require('../tenancy/tenantJobRunner');

/**
 * Start the automated daily backup job across all active tenants.
 * Runs every day at 2:00 AM with per-tenant locking and error isolation.
 */
function startBackupJob() {
  cron.schedule('0 2 * * *', async () => {
    logger.info('Starting automated daily database backup...');
    await runForEachActiveTenant('daily_backup', async (tenantCtx) => {
      await backupService.createBackup({
        companyId: tenantCtx.companyId,
        dbName: tenantCtx.dbName,
      });
    });
  });

  logger.info('Automated daily backup job scheduled (Runs at 02:00 AM).');
}

module.exports = { startBackupJob };
