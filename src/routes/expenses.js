const logger = require('../utils/logger.js');
const express = require('express');
const router = express.Router();
const { query, withTransaction } = require('../database/connection');
const { authMiddleware, requirePermission } = require('../middleware/auth');
const { validate, schemas, validateIdParam } = require('../middleware/validators');
const { saveStatement } = require('../utils/statementSaver');
const path = require('path');
const fs = require('fs');
const { logError } = require('../utils/errorLogger');
const { logAudit } = require('../middleware/audit');
const {
  getTenantPrivateDir,
  resolveSafePath,
  validateUploadedFile,
  removeFileSafe,
  createUploadMiddleware,
  sendPrivateFile,
} = require('../utils/fileStorage');
const { isMultiTenantEnabled } = require('../tenancy/tenantContext');

const upload = createUploadMiddleware({
  targetDir: () => getTenantPrivateDir('expense-receipts'),
  allowedTypes: ['pdf', 'jpg', 'png', 'webp', 'xlsx'],
  maxSizeBytes: 5 * 1024 * 1024,
  prefix: 'receipt',
});

router.use(authMiddleware);
router.use(requirePermission('manage_expenses'));

// GET /api/expenses
router.get('/', async (req, res) => {
  try {
    const { category, status, from_date, to_date, page = 1, limit = 50 } = req.query;
    let conditions = [];
    let params = [];
    let pc = 1;

    if (category) { conditions.push('e.category = ?'); params.push(category); }
    if (status) { conditions.push('e.status = ?'); params.push(status); }
    if (from_date) { conditions.push('e.expense_date >= ?'); params.push(from_date); }
    if (to_date) { conditions.push('e.expense_date <= ?'); params.push(to_date); }

    const where = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
    const offset = (parseInt(page, 10) - 1) * parseInt(limit, 10);

    const result = await query(
      `SELECT e.*, u.full_name as created_by_name, a.full_name as approver_name, v.name as vendor_name
       FROM expenses e
       LEFT JOIN users u ON e.created_by = u.id
       LEFT JOIN users a ON e.approver_id = a.id
       LEFT JOIN vendors v ON e.vendor_id = v.id
       ${where}
       ORDER BY e.expense_date DESC, e.created_at DESC
       LIMIT ? OFFSET ?`,
      [...params, parseInt(limit, 10), offset]
    );

    const countResult = await query(`SELECT COUNT(*) AS count FROM expenses e ${where}`, params);
    const sumResult = await query(`SELECT COALESCE(SUM(amount), 0) as total FROM expenses e ${where}`, params);

    res.json({
      success: true,
      data: result.rows,
      total_amount: parseFloat(sumResult.rows[0].total),
      pagination: { total: parseInt(countResult.rows[0].count), page: parseInt(page), limit: parseInt(limit) }
    });
  } catch (error) {
    logError(error, typeof req !== 'undefined' ? req : {}, { feature: 'expenses' });
    logger.error('Get expenses error:', error);
    res.status(500).json({ success: false, message: 'Failed to fetch expenses' });
  }
});

// GET /api/expenses/categories
router.get('/categories', async (req, res) => {
  try {
    const result = await query('SELECT * FROM expense_categories WHERE is_active = 1 ORDER BY name ASC');
    res.json({ success: true, data: result.rows });
  } catch (error) {
    logError(error, typeof req !== 'undefined' ? req : {}, { feature: 'expenses' });
    logger.error('Get expense categories error:', error);
    res.status(500).json({ success: false, message: 'Failed to fetch categories' });
  }
});

// POST /api/expenses/categories
router.post('/categories', async (req, res) => {
  try {
    const { name, description } = req.body;
    if (!name) return res.status(400).json({ success: false, message: 'Category name is required' });
    const result = await query(
      'INSERT INTO expense_categories (name) VALUES (?)',
      [name.toLowerCase().replace(/\s+/g, '_')]
    );
    const created = await query('SELECT * FROM expense_categories WHERE id = ?', [result.insertId]);
    res.status(201).json({ success: true, data: created.rows[0], message: 'Category added' });
  } catch (error) {
    logError(error, typeof req !== 'undefined' ? req : {}, { feature: 'expenses' });
    if (error.code === 'ER_DUP_ENTRY' || (error.message && error.message.includes('UNIQUE constraint failed'))) {
      return res.status(400).json({ success: false, message: 'Category already exists' });
    }
    res.status(500).json({ success: false, message: 'Failed to add category' });
  }
});

// DELETE /api/expenses/categories/:id
router.delete('/categories/:id', requirePermission('manage_expenses'), validateIdParam('id'), async (req, res) => {
  try {
    const result = await query('UPDATE expense_categories SET is_active = 0 WHERE id = ?', [req.params.id]);
    if (result.rowCount === 0) return res.status(404).json({ success: false, message: 'Category not found' });
    
    const updated = await query('SELECT * FROM expense_categories WHERE id = ?', [req.params.id]);
    res.json({ success: true, data: updated.rows[0], message: 'Category deactivated successfully' });
  } catch (error) {
    logError(error, typeof req !== 'undefined' ? req : {}, { feature: 'expenses' });
    res.status(500).json({ success: false, message: 'Failed to delete category' });
  }
});

// GET /api/expenses/:id
router.get('/:id', validateIdParam('id'), async (req, res) => {
  try {
    const result = await query(
      `SELECT e.*, u.full_name as created_by_name, a.full_name as approver_name, v.name as vendor_name
       FROM expenses e
       LEFT JOIN users u ON e.created_by = u.id
       LEFT JOIN users a ON e.approver_id = a.id
       LEFT JOIN vendors v ON e.vendor_id = v.id
       WHERE e.id = ?`,
      [req.params.id]
    );
    if (result.rows.length === 0) {
      return res.status(404).json({ success: false, message: 'Expense not found' });
    }
    res.json({ success: true, data: result.rows[0] });
  } catch (error) {
    logError(error, typeof req !== 'undefined' ? req : {}, { feature: 'expenses' });
    res.status(500).json({ success: false, message: 'Failed to fetch expense' });
  }
});

// GET /api/expenses/:id/receipt — authenticated private receipt download
router.get('/:id/receipt', validateIdParam('id'), async (req, res) => {
  try {
    const result = await query('SELECT id, receipt_url FROM expenses WHERE id = ?', [req.params.id]);
    if (result.rows.length === 0 || !result.rows[0].receipt_url) {
      return res.status(404).json({ success: false, message: 'Receipt not found' });
    }
    const storedName = path.basename(String(result.rows[0].receipt_url));
    const receiptsDir = getTenantPrivateDir('expense-receipts');
    let file = resolveSafePath(receiptsDir, storedName);
    if (!file || !fs.existsSync(file)) {
      if (isMultiTenantEnabled()) {
        return res.status(404).json({ success: false, message: 'Receipt file missing on disk' });
      }
      const legacyDir = process.env.UPLOAD_DIR || path.join(__dirname, '../../uploads');
      const legacyCandidate = resolveSafePath(legacyDir, storedName);
      if (legacyCandidate && fs.existsSync(legacyCandidate)) {
        file = legacyCandidate;
      } else {
        return res.status(404).json({ success: false, message: 'Receipt file missing on disk' });
      }
    }
    await logAudit(req, 'expenses', result.rows[0].id, 'view', `Downloaded receipt for expense ${result.rows[0].id}`);
    return sendPrivateFile(res, file, storedName);
  } catch (error) {
    logError(error, req, { feature: 'expenses' });
    res.status(500).json({ success: false, message: 'Failed to download receipt' });
  }
});

// POST /api/expenses
router.post('/', upload.single('receipt_file'), validate(schemas.createExpense), async (req, res) => {
  const uploadedPath = req.file?.path;
  try {
    const { expense_date, description, amount, payment_method, receipt_number, notes } = req.body;
    let { category } = req.body;
    const vendor_id = req.body.vendor_id === "" ? null : req.body.vendor_id;

    if (req.file) {
      const sigCheck = validateUploadedFile(uploadedPath, ['pdf', 'jpg', 'png', 'webp', 'xlsx']);
      if (!sigCheck.valid) {
        removeFileSafe(uploadedPath);
        return res.status(400).json({ success: false, message: sigCheck.reason });
      }
    }

    // Normalize category
    if (category) category = category.trim().toLowerCase().replace(/\s+/g, '_');

    const receipt_url = req.file ? req.file.filename : null;

    if (!expense_date || !category || !description || !amount || !payment_method) {
      removeFileSafe(uploadedPath);
      return res.status(400).json({ success: false, message: 'Date, category, description, amount, and payment method are required' });
    }
    if (parseFloat(amount) <= 0) {
      removeFileSafe(uploadedPath);
      return res.status(400).json({ success: false, message: 'Amount must be positive' });
    }

    const result = await query(
      `INSERT INTO expenses (expense_date, category, description, amount, payment_method, vendor_id, receipt_number, notes, receipt_url, created_by)
       VALUES (?,?,?,?,?,?,?,?,?,?)`,
      [expense_date, category, description, amount, payment_method, vendor_id, receipt_number, notes, receipt_url, req.user.userId]
    );
    const created = await query('SELECT * FROM expenses WHERE id = ?', [result.insertId]);

    res.status(201).json({ success: true, data: created.rows[0], message: 'Expense recorded successfully' });
  } catch (error) {
    removeFileSafe(uploadedPath);
    logError(error, typeof req !== 'undefined' ? req : {}, { feature: 'expenses' });
    res.status(500).json({ success: false, message: 'Failed to create expense' });
  }
});

// PUT /api/expenses/:id
router.put('/:id', validateIdParam('id'), upload.single('receipt_file'), validate(schemas.createExpense), async (req, res) => {
  const uploadedPath = req.file?.path;
  try {
    const { expense_date, description, amount, payment_method, receipt_number, notes } = req.body;
    let { category } = req.body;
    const vendor_id = req.body.vendor_id === "" ? null : req.body.vendor_id;

    if (req.file) {
      const sigCheck = validateUploadedFile(uploadedPath, ['pdf', 'jpg', 'png', 'webp', 'xlsx']);
      if (!sigCheck.valid) {
        removeFileSafe(uploadedPath);
        return res.status(400).json({ success: false, message: sigCheck.reason });
      }
    }

    // Normalize category
    if (category) category = category.trim().toLowerCase().replace(/\s+/g, '_');

    const receipt_url = req.file ? req.file.filename : null;

    // If no new file, keep existing receipt_url
    let updateQuery, params;
    if (receipt_url) {
      updateQuery = `UPDATE expenses SET expense_date=?, category=?, description=?, amount=?, payment_method=?,
        vendor_id=?, receipt_number=?, notes=?, receipt_url=? WHERE id=? AND status='pending'`;
      params = [expense_date, category, description, amount, payment_method, vendor_id, receipt_number, notes, receipt_url, req.params.id];
    } else {
      updateQuery = `UPDATE expenses SET expense_date=?, category=?, description=?, amount=?, payment_method=?,
        vendor_id=?, receipt_number=?, notes=? WHERE id=? AND status='pending'`;
      params = [expense_date, category, description, amount, payment_method, vendor_id, receipt_number, notes, req.params.id];
    }

    const result = await query(updateQuery, params);
    if (result.rowCount === 0) {
      removeFileSafe(uploadedPath);
      return res.status(404).json({ success: false, message: 'Expense not found or cannot be edited (only pending expenses can be edited)' });
    }
    const updated = await query('SELECT * FROM expenses WHERE id = ?', [req.params.id]);
    res.json({ success: true, data: updated.rows[0], message: 'Expense updated successfully' });
  } catch (error) {
    removeFileSafe(uploadedPath);
    logError(error, typeof req !== 'undefined' ? req : {}, { feature: 'expenses' });
    res.status(500).json({ success: false, message: 'Failed to update expense' });
  }
});

// PUT /api/expenses/:id/approve
router.put('/:id/approve', validateIdParam('id'), async (req, res) => {
  try {
    const { approval_notes } = req.body;
    
    // Finding 2: Prevent self-approval
    const check = await query('SELECT created_by FROM expenses WHERE id = ? AND status = \'pending\'', [req.params.id]);
    if (check.rows.length === 0) return res.status(404).json({ success: false, message: 'Expense not found or already processed' });
    if (check.rows[0].created_by === req.user.userId && req.user.role !== 'admin') {
      return res.status(403).json({ success: false, message: 'Cannot approve your own expense' });
    }

    const result = await query(
      `UPDATE expenses SET status='approved', approver_id=?, approval_date=CURRENT_TIMESTAMP, approval_notes=?
       WHERE id=? AND status='pending'`,
      [req.user.userId, approval_notes, req.params.id]
    );
    const updated = await query(
      `SELECT e.*, v.name as vendor_name FROM expenses e LEFT JOIN vendors v ON e.vendor_id = v.id WHERE e.id = ?`,
      [req.params.id]
    );
    const exp = updated.rows[0];

    // Auto-save Vendor statement on approval
    saveStatement({
      domain: 'vendor',
      statement_number: `VS-${(exp.vendor_name || 'Unknown').replace(/\s+/g, '_')}-${exp.expense_date}`,
      title: `Vendor Expense Approved: ${exp.vendor_name || 'Unknown'} - ${exp.description}`,
      reference_id: exp.id,
      reference_type: 'expense_approved',
      statement_data: exp,
      total_amount: parseFloat(exp.amount),
      party_name: exp.vendor_name || 'Unknown',
      party_id: exp.vendor_id,
      generated_by: req.user.userId
    });

    res.json({ success: true, data: exp, message: 'Expense approved' });
  } catch (error) {
    logError(error, typeof req !== 'undefined' ? req : {}, { feature: 'expenses' });
    res.status(500).json({ success: false, message: 'Failed to approve expense' });
  }
});

// PUT /api/expenses/:id/reject
router.put('/:id/reject', validateIdParam('id'), async (req, res) => {
  try {
    const { approval_notes } = req.body;

    // Finding 2: Prevent self-rejection (for consistency, though self-approval is the main risk)
    const check = await query('SELECT created_by FROM expenses WHERE id = ? AND status = \'pending\'', [req.params.id]);
    if (check.rows.length === 0) return res.status(404).json({ success: false, message: 'Expense not found or already processed' });
    if (check.rows[0].created_by === req.user.userId && req.user.role !== 'admin') {
      return res.status(403).json({ success: false, message: 'Cannot reject your own expense' });
    }

    const result = await query(
      `UPDATE expenses SET status='rejected', approver_id=?, approval_date=CURRENT_TIMESTAMP, approval_notes=?
       WHERE id=? AND status='pending'`,
      [req.user.userId, approval_notes, req.params.id]
    );
    const updated = await query('SELECT * FROM expenses WHERE id = ?', [req.params.id]);
    res.json({ success: true, data: updated.rows[0], message: 'Expense rejected' });
  } catch (error) {
    logError(error, typeof req !== 'undefined' ? req : {}, { feature: 'expenses' });
    res.status(500).json({ success: false, message: 'Failed to reject expense' });
  }
});

// DELETE /api/expenses/:id
router.delete('/:id', validateIdParam('id'), async (req, res) => {
  try {
    const result = await query(
      "DELETE FROM expenses WHERE id = ? AND status = 'pending'",
      [req.params.id]
    );
    if (result.rowCount === 0) {
      return res.status(404).json({ success: false, message: 'Expense not found or cannot be deleted' });
    }
    res.json({ success: true, message: 'Expense deleted successfully' });
  } catch (error) {
    logError(error, typeof req !== 'undefined' ? req : {}, { feature: 'expenses' });
    res.status(500).json({ success: false, message: 'Failed to delete expense' });
  }
});

// POST /api/expenses/:id/pay
router.post('/:id/pay', validateIdParam('id'), async (req, res) => {
  try {
    const { amount, payment_method, payment_date, reference_number, notes } = req.body;
    const paymentAmount = parseFloat(amount);

    if (isNaN(paymentAmount) || paymentAmount <= 0) {
      return res.status(400).json({ success: false, message: 'Invalid payment amount' });
    }

    // 1. Get the expense to check current balance
    const expRes = await query('SELECT * FROM expenses WHERE id = ?', [req.params.id]);
    if (expRes.rows.length === 0) {
      return res.status(404).json({ success: false, message: 'Expense not found' });
    }
    const expense = expRes.rows[0];

    // Allowed to pay if status is pending, approved, or partially_paid?
    // Wait, the status is restricted to pending, approved, rejected, paid. 
    // We can just check if it's already fully paid.
    if (expense.status === 'rejected') {
      return res.status(400).json({ success: false, message: 'Cannot pay a rejected expense' });
    }

    const currentPaid = parseFloat(expense.amount_paid) || 0;
    const newPaid = currentPaid + paymentAmount;
    
    if (newPaid > parseFloat(expense.amount)) {
      return res.status(400).json({ success: false, message: `Payment amount exceeds remaining balance. Max allowed: ${parseFloat(expense.amount) - currentPaid}` });
    }

    let newStatus = expense.status; 
    if (newPaid >= parseFloat(expense.amount)) {
      newStatus = 'paid';
    }

    await withTransaction(async (tx) => {
      await tx.query(
        `INSERT INTO vendor_payments (vendor_id, expense_id, payment_date, amount, payment_method, reference_number, notes, created_by)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        [expense.vendor_id, expense.id, payment_date || new Date().toISOString().split('T')[0], paymentAmount, payment_method || 'bank_transfer', reference_number, notes, req.user.userId]
      );

      await tx.query(
        `UPDATE expenses SET amount_paid = ?, status = ? WHERE id = ?`,
        [newPaid, newStatus, expense.id]
      );
    });

    const updated = await query('SELECT * FROM expenses WHERE id = ?', [expense.id]);
    const finalExpense = updated.rows[0];

    const vendorRes = await query('SELECT name FROM vendors WHERE id = ?', [expense.vendor_id]);
    const vendorName = vendorRes.rows.length > 0 ? vendorRes.rows[0].name : (expense.vendor_name || 'Unknown');
    const payDate = payment_date || new Date().toISOString().split('T')[0];

    saveStatement({
      domain: 'vendor',
      statement_number: `VP-${vendorName.replace(/\s+/g, '_')}-${payDate}`,
      title: `Vendor Payment: ${vendorName} - ₹${paymentAmount.toLocaleString()}`,
      reference_id: expense.id,
      reference_type: 'vendor_payment',
      statement_data: {
        expense_id: expense.id, vendor_name: vendorName, description: expense.description,
        category: expense.category, expense_amount: parseFloat(expense.amount),
        payment_amount: paymentAmount, total_paid: newPaid, payment_method: payment_method || 'bank_transfer',
        reference_number, payment_date: payDate, status: newStatus
      },
      total_amount: paymentAmount,
      party_name: vendorName,
      party_id: expense.vendor_id,
      generated_by: req.user.userId
    });

    logAudit(req, 'vendor_payments', expense.id, 'create', `Recorded payment of ₹${paymentAmount} for expense #${expense.id}`);

    res.json({ success: true, data: finalExpense, message: 'Payment recorded successfully' });
  } catch (error) {
    logError(error, typeof req !== 'undefined' ? req : {}, { feature: 'expenses' });
    logger.error('Pay expense error:', error);
    res.status(500).json({ success: false, message: 'Failed to record payment' });
  }
});

module.exports = router;
