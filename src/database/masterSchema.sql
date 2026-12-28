-- Master control-plane schema (saas_master).
-- Stores tenant registry, domains, platform admins, subscriptions, migrations, and email lookup directory.

SET NAMES utf8mb4;
SET CHARACTER SET utf8mb4;

CREATE TABLE IF NOT EXISTS companies (
    id INT AUTO_INCREMENT PRIMARY KEY,
    name VARCHAR(255) NOT NULL,
    slug VARCHAR(63) NOT NULL UNIQUE,
    subdomain VARCHAR(63) NOT NULL UNIQUE,
    db_name VARCHAR(64) NOT NULL UNIQUE,
    status ENUM('provisioning', 'pending_verification', 'trial', 'active', 'past_due', 'suspended', 'deleted') NOT NULL DEFAULT 'provisioning',
    plan_id VARCHAR(64) NOT NULL DEFAULT 'trial',
    region VARCHAR(32) NOT NULL DEFAULT 'ap-south-1',
    contact_email VARCHAR(255),
    gst_number VARCHAR(20),
    created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    INDEX idx_companies_status (status),
    INDEX idx_companies_slug (slug)
);

CREATE TABLE IF NOT EXISTS company_domains (
    id INT AUTO_INCREMENT PRIMARY KEY,
    company_id INT NOT NULL,
    domain VARCHAR(255) NOT NULL UNIQUE,
    is_primary TINYINT(1) NOT NULL DEFAULT 0,
    verified_at DATETIME NULL,
    created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (company_id) REFERENCES companies(id) ON DELETE CASCADE,
    INDEX idx_company_domains_company (company_id)
);

CREATE TABLE IF NOT EXISTS platform_admins (
    id INT AUTO_INCREMENT PRIMARY KEY,
    email VARCHAR(255) NOT NULL UNIQUE,
    password_hash VARCHAR(255) NOT NULL,
    full_name VARCHAR(255) NOT NULL,
    is_active TINYINT(1) NOT NULL DEFAULT 1,
    token_version INT NOT NULL DEFAULT 0,
    last_login DATETIME NULL,
    created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS subscriptions (
    id INT AUTO_INCREMENT PRIMARY KEY,
    company_id INT NOT NULL,
    provider VARCHAR(32) NOT NULL DEFAULT 'razorpay',
    provider_customer_id VARCHAR(128) NULL,
    provider_subscription_id VARCHAR(128) NULL UNIQUE,
    plan_id VARCHAR(64) NOT NULL DEFAULT 'trial',
    status ENUM('trial', 'active', 'past_due', 'halted', 'cancelled', 'expired') NOT NULL DEFAULT 'trial',
    max_users INT NOT NULL DEFAULT 5,
    max_employees INT NOT NULL DEFAULT 50,
    current_period_start DATETIME NULL,
    current_period_end DATETIME NULL,
    trial_ends_at DATETIME NULL,
    created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    FOREIGN KEY (company_id) REFERENCES companies(id) ON DELETE CASCADE,
    INDEX idx_subscriptions_company (company_id),
    INDEX idx_subscriptions_status (status)
);

CREATE TABLE IF NOT EXISTS billing_events (
    id INT AUTO_INCREMENT PRIMARY KEY,
    company_id INT NULL,
    provider VARCHAR(32) NOT NULL DEFAULT 'razorpay',
    event_id VARCHAR(128) NOT NULL UNIQUE,
    event_type VARCHAR(100) NOT NULL,
    payload_json LONGTEXT NOT NULL,
    processed_at DATETIME NULL,
    created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (company_id) REFERENCES companies(id) ON DELETE SET NULL,
    INDEX idx_billing_events_company (company_id)
);

CREATE TABLE IF NOT EXISTS tenant_migrations (
    id INT AUTO_INCREMENT PRIMARY KEY,
    company_id INT NOT NULL,
    filename VARCHAR(255) NOT NULL,
    checksum CHAR(64) NOT NULL,
    status ENUM('applied', 'failed') NOT NULL DEFAULT 'applied',
    error_message TEXT NULL,
    applied_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    UNIQUE KEY uq_tenant_migration (company_id, filename),
    FOREIGN KEY (company_id) REFERENCES companies(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS onboarding_tokens (
    id INT AUTO_INCREMENT PRIMARY KEY,
    company_id INT NOT NULL,
    token_hash CHAR(64) NOT NULL UNIQUE,
    email VARCHAR(255) NOT NULL,
    purpose ENUM('verify_email', 'initial_admin', 'invite') NOT NULL,
    expires_at DATETIME NOT NULL,
    used_at DATETIME NULL,
    created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (company_id) REFERENCES companies(id) ON DELETE CASCADE,
    INDEX idx_onboarding_company (company_id)
);

-- Maps active user emails to company_id so login can resolve a tenant when
-- neither subdomain nor company_slug is supplied (never exposes company membership on collision).
CREATE TABLE IF NOT EXISTS tenant_user_directory (
    id INT AUTO_INCREMENT PRIMARY KEY,
    email VARCHAR(255) NOT NULL,
    company_id INT NOT NULL,
    is_active TINYINT(1) NOT NULL DEFAULT 1,
    created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    UNIQUE KEY uq_directory_email_company (email, company_id),
    INDEX idx_directory_email (email),
    FOREIGN KEY (company_id) REFERENCES companies(id) ON DELETE CASCADE
);
