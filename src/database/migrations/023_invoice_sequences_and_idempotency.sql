-- FIN-03: Atomic invoice numbering, payment idempotency, and immutable financial audit events.
CREATE TABLE IF NOT EXISTS invoice_sequences (
    financial_year VARCHAR(10) PRIMARY KEY,
    last_number INT NOT NULL DEFAULT 0,
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS payment_idempotency_keys (
    idempotency_key VARCHAR(128) PRIMARY KEY,
    invoice_id INT NOT NULL,
    payment_id INT NOT NULL,
    response_json LONGTEXT NOT NULL,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (invoice_id) REFERENCES invoices(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS financial_audit_events (
    id INT AUTO_INCREMENT PRIMARY KEY,
    entity_type VARCHAR(50) NOT NULL,
    entity_id INT NOT NULL,
    event_type VARCHAR(50) NOT NULL,
    amount DECIMAL(12,2) NOT NULL DEFAULT 0,
    payload_json LONGTEXT,
    actor_id INT,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    INDEX idx_fin_audit_entity (entity_type, entity_id),
    INDEX idx_fin_audit_event (event_type, created_at)
);
