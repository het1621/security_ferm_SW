-- Migration to add TDS tracking to invoices and payments
ALTER TABLE payments ADD COLUMN tds_deducted DOUBLE DEFAULT 0;
ALTER TABLE invoices ADD COLUMN tds_deducted DOUBLE DEFAULT 0;
