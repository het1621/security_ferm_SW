const logger = require('./logger.js');
const crypto = require('crypto');

/**
 * src/utils/startupSecurityCheck.js
 * Environment & Secrets Audit
 * Runs at server startup and validates required configuration.
 */

const PLACEHOLDER_PATTERNS = [
  /your_.*password/i,
  /your_.*key/i,
  /your_.*email/i,
  /change_me/i,
  /secret_key/i,
  /placeholder/i,
];

function isPlaceholder(value) {
  if (!value) return true;
  return PLACEHOLDER_PATTERNS.some((pattern) => pattern.test(value));
}

function runStartupSecurityCheck() {
  const warnings = [];
  const errors = [];
  const nodeEnv = process.env.NODE_ENV || 'development';
  const isProduction = nodeEnv === 'production';

  // PORT
  if (!process.env.PORT) {
    process.env.PORT = '3000';
  }

  // JWT_SECRET
  let jwtSecret = process.env.JWT_SECRET;
  if (!jwtSecret || jwtSecret.trim() === '') {
    if (isProduction) {
      errors.push('JWT_SECRET is not set — required in production to issue and verify persistent tokens');
    } else {
      const fallbackSecret = crypto.randomBytes(32).toString('hex');
      process.env.JWT_SECRET = fallbackSecret;
      warnings.push('JWT_SECRET was not set in .env — generated a secure runtime secret for this session');
    }
  } else if (isPlaceholder(jwtSecret)) {
    if (isProduction) {
      errors.push('JWT_SECRET is using an insecure placeholder in production');
    } else {
      warnings.push('JWT_SECRET looks like a placeholder — consider generating a strong random secret (32+ characters)');
    }
  } else if (jwtSecret.length < 32) {
    warnings.push(`JWT_SECRET is shorter than recommended (${jwtSecret.length} chars) — minimum 32 characters suggested`);
  }

  // NODE_ENV
  if (!process.env.NODE_ENV) {
    warnings.push('NODE_ENV is not set — defaulting to development mode');
  } else if (nodeEnv !== 'production' && nodeEnv !== 'development' && nodeEnv !== 'test') {
    warnings.push(`NODE_ENV has unexpected value: "${nodeEnv}"`);
  }

  // Database configuration: fail closed in production if root or empty password is used
  if (!process.env.DB_HOST) {
    process.env.DB_HOST = '127.0.0.1';
  }
  if (!process.env.DB_NAME) {
    if (isProduction) {
      errors.push('DB_NAME is not set — required in production');
    } else {
      process.env.DB_NAME = 'security_firm_db';
      warnings.push('DB_NAME not set — defaulting to security_firm_db for local development');
    }
  }
  if (!process.env.DB_USER) {
    if (isProduction) {
      errors.push('DB_USER is not set — use a dedicated least-privilege MySQL user in production');
    } else {
      warnings.push('DB_USER is not set — please configure a dedicated least-privilege DB user in .env');
    }
  } else if (process.env.DB_USER.toLowerCase() === 'root') {
    if (isProduction) {
      errors.push('DB_USER must not be "root" in production — use a least-privilege application account');
    } else {
      warnings.push('DB_USER is "root" — switch to a dedicated least-privilege MySQL user');
    }
  }
  if (!process.env.DB_PASSWORD) {
    if (isProduction) {
      errors.push('DB_PASSWORD is empty — required in production');
    } else {
      warnings.push('DB_PASSWORD is empty — set a strong database password in .env');
    }
  }
  if (isProduction && !process.env.ALLOWED_ORIGINS && !process.env.FRONTEND_URL) {
    errors.push('ALLOWED_ORIGINS (or FRONTEND_URL) must be set explicitly in production');
  }

  // Multi-tenant SaaS guardrails — validate effective master, tenant, and provisioner accounts.
  if (process.env.MULTI_TENANT === 'true') {
    if (isProduction && !process.env.BASE_DOMAIN) {
      errors.push('BASE_DOMAIN must be set in production when MULTI_TENANT=true');
    }
    if (isProduction && !process.env.MASTER_DB_NAME) {
      errors.push('MASTER_DB_NAME must be set in production when MULTI_TENANT=true');
    }

    const effMasterUser = process.env.MASTER_DB_USER || process.env.DB_USER || '';
    const effMasterPass =
      process.env.MASTER_DB_PASSWORD !== undefined
        ? process.env.MASTER_DB_PASSWORD
        : (process.env.DB_PASSWORD || '');
    const effTenantUser = process.env.TENANT_DB_USER || process.env.DB_USER || '';
    const effTenantPass =
      process.env.TENANT_DB_PASSWORD !== undefined
        ? process.env.TENANT_DB_PASSWORD
        : (process.env.DB_PASSWORD || '');
    const effProvisionerUser = process.env.PROVISIONER_DB_USER || process.env.DB_USER || '';
    const effProvisionerPass =
      process.env.PROVISIONER_DB_PASSWORD !== undefined
        ? process.env.PROVISIONER_DB_PASSWORD
        : (process.env.DB_PASSWORD || '');

    const validateEffectiveAccount = (label, user, pass) => {
      if (!user) {
        if (isProduction) errors.push(`${label} user is not set in production`);
        return;
      }
      if (user.toLowerCase() === 'root') {
        if (isProduction) {
          errors.push(`${label} must not be "root" in production — use a dedicated least-privilege MySQL account`);
        } else {
          warnings.push(`${label} is "root" — switch to a dedicated least-privilege MySQL user`);
        }
      }
      if (!pass) {
        if (isProduction) {
          errors.push(`${label} password is empty — required in production`);
        } else {
          warnings.push(`${label} password is empty — set a strong database password in .env`);
        }
      }
    };

    validateEffectiveAccount('Effective MASTER_DB', effMasterUser, effMasterPass);
    validateEffectiveAccount('Effective TENANT_DB', effTenantUser, effTenantPass);
    if (process.env.PROVISIONER_DB_USER) {
      validateEffectiveAccount('PROVISIONER_DB', effProvisionerUser, effProvisionerPass);
    } else if (isProduction) {
      warnings.push('PROVISIONER_DB_USER is not set separately — configure a dedicated provisioning account isolated from TENANT_DB_USER');
    }

    if (effMasterUser && effTenantUser && effMasterUser === effTenantUser) {
      warnings.push('Effective MASTER_DB_USER and TENANT_DB_USER are identical — separate privileges for least-privilege isolation');
    }
    if (process.env.PROVISIONER_DB_USER && effTenantUser && process.env.PROVISIONER_DB_USER === effTenantUser) {
      warnings.push('PROVISIONER_DB_USER and TENANT_DB_USER are identical — keep runtime tenant credentials strictly DML-scoped');
    }
  }

  // Field & backup encryption keys (mandatory in production)
  if (isProduction) {
    if (!process.env.DATA_ENCRYPTION_KEY && !process.env.DATA_ENCRYPTION_KEYS_JSON) {
      errors.push('DATA_ENCRYPTION_KEY (or DATA_ENCRYPTION_KEYS_JSON) is required in production for PII encryption');
    }
    if (!process.env.BACKUP_ENCRYPTION_KEY) {
      errors.push('BACKUP_ENCRYPTION_KEY is required in production for encrypted database backups');
    }
  } else {
    if (!process.env.DATA_ENCRYPTION_KEY && !process.env.DATA_ENCRYPTION_KEYS_JSON) {
      warnings.push('DATA_ENCRYPTION_KEY is not set — field-level encryption for Aadhaar/PAN/bank numbers will fail when invoked');
    }
    if (!process.env.BACKUP_ENCRYPTION_KEY) {
      warnings.push('BACKUP_ENCRYPTION_KEY is not set — encrypted backup creation will fail when invoked');
    }
  }

  // SMTP credentials
  const smtpUser = process.env.SMTP_USER;
  const smtpPass = process.env.SMTP_PASSWORD;
  if (smtpUser && isPlaceholder(smtpUser)) {
    warnings.push('SMTP_USER appears to be a placeholder — email sending will fail');
  }
  if (smtpPass && isPlaceholder(smtpPass)) {
    warnings.push('SMTP_PASSWORD appears to be a placeholder — email sending will fail');
  }

  // BCRYPT_ROUNDS
  const rounds = parseInt(process.env.BCRYPT_ROUNDS);
  if (rounds && rounds < 10) {
    warnings.push(`BCRYPT_ROUNDS=${rounds} is low — use 10 or higher`);
  }

  // Output & Decision
  if (errors.length > 0) {
    logger.error('\n🔴 CONFIGURATION ERRORS — Server cannot start:');
    errors.forEach((e) => logger.error(`   ✗ ${e}`));
    return false;
  }

  if (warnings.length > 0) {
    logger.warn('\n🟡 CONFIGURATION NOTICE:');
    warnings.forEach((w) => logger.warn(`   ⚠  ${w}`));
  }

  logger.info('✅ Startup checks passed — environment and secrets configured');
  return true;
}

module.exports = { runStartupSecurityCheck };
