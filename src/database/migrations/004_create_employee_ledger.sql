CREATE TABLE IF NOT EXISTS employee_ledger (
    id INT AUTO_INCREMENT PRIMARY KEY,
    employee_id INT NOT NULL REFERENCES employees(id),
    transaction_date DATE NOT NULL,
    type VARCHAR(20) NOT NULL CHECK (type IN ('addition', 'deduction')),
    category VARCHAR(100) NOT NULL,
    amount DOUBLE NOT NULL,
    description TEXT,
    payroll_id INT REFERENCES payroll(id),
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    created_by INT REFERENCES users(id)
);

CREATE INDEX idx_ledger_employee ON employee_ledger(employee_id);
CREATE INDEX idx_ledger_payroll ON employee_ledger(payroll_id);
