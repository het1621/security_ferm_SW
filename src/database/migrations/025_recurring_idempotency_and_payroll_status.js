/**
 * Migration 025:
 * 1. Add billing_period_start, billing_period_end, and a unique idempotency key on
 *    recurring_invoice_log so concurrent cron + manual triggers cannot double-bill a period.
 * 2. Widen payroll.payment_status CHECK constraint to include 'approved' for the
 *    pending -> approved -> paid workflow.
 */
async function columnExists(conn, tableName, columnName) {
  const [rows] = await conn.query(
    `SELECT COUNT(*) AS cnt
     FROM information_schema.columns
     WHERE table_schema = DATABASE() AND table_name = ? AND column_name = ?`,
    [tableName, columnName]
  );
  return Number(rows[0]?.cnt || 0) > 0;
}

async function indexExists(conn, tableName, indexName) {
  const [rows] = await conn.query(
    `SELECT COUNT(*) AS cnt
     FROM information_schema.statistics
     WHERE table_schema = DATABASE() AND table_name = ? AND index_name = ?`,
    [tableName, indexName]
  );
  return Number(rows[0]?.cnt || 0) > 0;
}

async function checkConstraintExists(conn, tableName, constraintName) {
  const [rows] = await conn.query(
    `SELECT COUNT(*) AS cnt
     FROM information_schema.table_constraints
     WHERE table_schema = DATABASE()
       AND table_name = ?
       AND constraint_name = ?
       AND constraint_type = 'CHECK'`,
    [tableName, constraintName]
  );
  return Number(rows[0]?.cnt || 0) > 0;
}

async function up(conn) {
  // 1. Recurring invoice log idempotency columns & unique constraint
  if (!(await columnExists(conn, 'recurring_invoice_log', 'billing_period_start'))) {
    await conn.query(
      'ALTER TABLE recurring_invoice_log ADD COLUMN billing_period_start DATE NULL AFTER generated_invoice_id'
    );
  }
  if (!(await columnExists(conn, 'recurring_invoice_log', 'billing_period_end'))) {
    await conn.query(
      'ALTER TABLE recurring_invoice_log ADD COLUMN billing_period_end DATE NULL AFTER billing_period_start'
    );
  }
  if (!(await indexExists(conn, 'recurring_invoice_log', 'uq_recurring_billing_period'))) {
    await conn.query(
      `ALTER TABLE recurring_invoice_log
       ADD UNIQUE KEY uq_recurring_billing_period (recurring_invoice_id, billing_period_start, billing_period_end)`
    );
  }

  // 2. Payroll approval status CHECK constraint
  if (await checkConstraintExists(conn, 'payroll', 'chk_payroll_status')) {
    await conn.query('ALTER TABLE payroll DROP CHECK chk_payroll_status');
  }
  await conn.query(
    `ALTER TABLE payroll
     ADD CONSTRAINT chk_payroll_status CHECK (payment_status IN ('pending','approved','paid','cancelled'))`
  );

  // 3. Dedicated entity_budgets table for /api/budgets (migration 018 replaced legacy `budgets` table).
  await conn.query(`
    CREATE TABLE IF NOT EXISTS entity_budgets (
      id INT AUTO_INCREMENT PRIMARY KEY,
      entity_type VARCHAR(50) NOT NULL CHECK (entity_type IN ('global', 'client', 'vendor', 'site', 'internal')),
      entity_id INT NULL,
      budget_category VARCHAR(100) NULL,
      amount DOUBLE NOT NULL CHECK (amount > 0),
      period_start DATE NOT NULL,
      period_end DATE NOT NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    )
  `);
}

module.exports = { up };
