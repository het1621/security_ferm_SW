const logger = require('../utils/logger.js');
const express = require('express');
const router = express.Router();
const { query, withTransaction } = require('../database/connection');
const { authMiddleware, requirePermission } = require('../middleware/auth');
const { validate, schemas } = require('../middleware/validators');
const { logError } = require('../utils/errorLogger');
const { logAudit } = require('../middleware/audit');
const path = require('path');
const exceljs = require('exceljs');
const {
  getTenantPrivateDir,
  validateUploadedFile,
  removeFileSafe,
  createUploadMiddleware,
} = require('../utils/fileStorage');

const upload = createUploadMiddleware({
  targetDir: () => getTenantPrivateDir('tmp'),
  allowedTypes: ['xlsx'],
  maxSizeBytes: 10 * 1024 * 1024,
  prefix: 'client_import',
});

router.use(authMiddleware);
router.use(requirePermission('manage_invoices'));

// GET /api/clients
router.get('/', async (req, res) => {
  try {
    const { search, city, is_active, page = 1, limit = 50 } = req.query;
    let whereConditions = [];
    let params = [];
    let paramCount = 1;

    if (search) {
      whereConditions.push('(c.name LIKE ? OR c.contact_person LIKE ? OR c.phone LIKE ?)');
      params.push(`%${search}%`, `%${search}%`, `%${search}%`);
    }
    if (city) {
      whereConditions.push('c.city LIKE ?');
      params.push(`%${city}%`);
    }
    if (is_active !== undefined) {
      whereConditions.push('c.is_active = ?');
      params.push(is_active === 'true');
    }

    const whereClause = whereConditions.length > 0 ? `WHERE ${whereConditions.join(' AND ')}` : '';
    const offset = (parseInt(page, 10) - 1) * parseInt(limit, 10);

    const result = await query(
      `SELECT c.*,
        (SELECT COUNT(*) FROM invoices i WHERE i.client_id = c.id) as total_invoices,
        (SELECT COALESCE(SUM(i.final_amount), 0) FROM invoices i WHERE i.client_id = c.id AND i.status != 'cancelled') as total_billed,
        (SELECT COALESCE(SUM(i.payment_received), 0) FROM invoices i WHERE i.client_id = c.id) as total_paid,
        (SELECT COUNT(*) FROM employees e WHERE e.assigned_client_id = c.id AND e.is_active = 1) as employee_count
       FROM clients c
       ${whereClause}
       ORDER BY c.is_active DESC, c.name ASC
       LIMIT ? OFFSET ?`,
      [...params, parseInt(limit, 10), offset]
    );

    const countResult = await query(`SELECT COUNT(*) AS count FROM clients c ${whereClause}`, params);
    const total = parseInt(countResult.rows[0].count);

    res.json({
      success: true,
      data: result.rows,
      pagination: { total, page: parseInt(page), limit: parseInt(limit), pages: Math.ceil(total / parseInt(limit)) }
    });
  } catch (error) {
    logError(error, typeof req !== 'undefined' ? req : {}, { feature: 'clients' });
    logger.error('Get clients error:', error);
    res.status(500).json({ success: false, message: 'Failed to fetch clients' });
  }
});

// GET /api/clients/:id
router.get('/:id', async (req, res) => {
  try {
    const result = await query(
      `SELECT c.*, 
        (SELECT COALESCE(SUM(i.final_amount), 0) FROM invoices i WHERE i.client_id = c.id AND i.status != 'cancelled') as total_billed,
        (SELECT COALESCE(SUM(i.payment_received), 0) FROM invoices i WHERE i.client_id = c.id) as total_paid,
        (SELECT COUNT(*) FROM employees e WHERE e.assigned_client_id = c.id AND e.is_active = 1) as employee_count
       FROM clients c WHERE c.id = ?`,
      [req.params.id]
    );
    if (result.rows.length === 0) {
      return res.status(404).json({ success: false, message: 'Client not found' });
    }
    res.json({ success: true, data: result.rows[0] });
  } catch (error) {
    logError(error, typeof req !== 'undefined' ? req : {}, { feature: 'clients' });
    res.status(500).json({ success: false, message: 'Failed to fetch client' });
  }
});

// POST /api/clients/import
router.post('/import', upload.single('file'), async (req, res) => {
  const filePath = req.file?.path;
  const MAX_IMPORT_ROWS = 1000;
  try {
    if (!req.file) {
      return res.status(400).json({ success: false, message: 'No file uploaded' });
    }

    const sigCheck = validateUploadedFile(filePath, ['xlsx']);
    if (!sigCheck.valid) {
      return res.status(400).json({ success: false, message: sigCheck.reason });
    }

    const workbook = new exceljs.Workbook();
    await workbook.xlsx.readFile(filePath);

    const worksheet = workbook.getWorksheet(1);
    if (!worksheet) {
      return res.status(400).json({ success: false, message: 'Invalid or empty Excel file' });
    }

    const validRows = [];
    const errors = [];
    let dataRowCount = 0;
    const todayIso = new Date().toISOString().split('T')[0];
    const emailRe = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

    worksheet.eachRow({ includeEmpty: false }, (row, rowNumber) => {
      if (rowNumber === 1) return; // Header row
      dataRowCount++;
      if (dataRowCount > MAX_IMPORT_ROWS) return;

      const name = String(row.getCell(1).value ?? '').trim();
      const address = String(row.getCell(2).value ?? '').trim();
      const city = String(row.getCell(3).value ?? '').trim();
      const phone = String(row.getCell(4).value ?? '').trim();
      const email = String(row.getCell(5).value ?? '').trim();
      const monthlyRate = Number(row.getCell(6).value);

      if (!name || !address || !city || !Number.isFinite(monthlyRate) || monthlyRate <= 0) {
        errors.push({ row: rowNumber, reason: 'Missing required fields or invalid monthly rate' });
        return;
      }
      if (email && !emailRe.test(email)) {
        errors.push({ row: rowNumber, reason: `Invalid email format: ${email}` });
        return;
      }

      validRows.push({
        rowNumber,
        name,
        address,
        city,
        phone: phone || null,
        email: email || null,
        monthlyRate,
        contractStartDate: todayIso,
      });
    });

    if (dataRowCount > MAX_IMPORT_ROWS) {
      return res.status(400).json({
        success: false,
        message: `Workbook exceeds maximum allowed ${MAX_IMPORT_ROWS} data rows`,
      });
    }

    const importedCount = await withTransaction(async (tx) => {
      let inserted = 0;
      for (const r of validRows) {
        await tx.query(
          `INSERT INTO clients (name, address, city, phone, email, monthly_rate, contract_start_date, created_by)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
          [r.name, r.address, r.city, r.phone, r.email, r.monthlyRate, r.contractStartDate, req.user.userId]
        );
        inserted++;
      }
      return inserted;
    });

    await logAudit(req, 'clients', null, 'create', `Bulk imported ${importedCount} clients`);

    res.json({
      success: true,
      message: `Successfully imported ${importedCount} clients. Skipped ${errors.length} invalid rows.`,
      data: { imported: importedCount, skipped: errors.length, errors: errors.slice(0, 50) },
    });
  } catch (error) {
    logger.error('Client import error:', error);
    res.status(500).json({ success: false, message: 'Failed to process the import file' });
  } finally {
    removeFileSafe(filePath);
  }
});

// POST /api/clients
router.post('/', validate(schemas.createClient), async (req, res) => {
  try {
    const { name, address, city, state = 'Gujarat', postal_code, email, phone, contact_person, gst_number, monthly_rate, contract_start_date, contract_end_date, notes } = req.body;
    if (!name || !address || !city || !monthly_rate || !contract_start_date) {
      return res.status(400).json({ success: false, message: 'Name, address, city, monthly rate, and contract start date are required' });
    }
    if (parseFloat(monthly_rate) <= 0) {
      return res.status(400).json({ success: false, message: 'Monthly rate must be positive' });
    }

    // Check for duplicate client name
    const existingClient = await query(
      'SELECT id FROM clients WHERE name LIKE ? AND is_active = 1 LIMIT 1',
      [name]
    );
    if (existingClient.rows.length > 0) {
      return res.status(400).json({ success: false, message: 'A client with this exact name already exists. Please use the Edit button (pencil icon) on the existing client instead of creating a new one.' });
    }

    const result = await query(
      `INSERT INTO clients (name, address, city, state, postal_code, email, phone, contact_person, gst_number, monthly_rate, contract_start_date, contract_end_date, notes, created_by)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      [name, address, city, state, postal_code, email, phone, contact_person, gst_number, monthly_rate, contract_start_date, contract_end_date || null, notes, req.user.userId]
    );
    const created = await query('SELECT * FROM clients WHERE id = ?', [result.insertId]);

    await logAudit(req, 'clients', result.insertId, 'create', `Created client: ${name}`);

    res.status(201).json({ success: true, data: created.rows[0], message: 'Client created successfully' });
  } catch (error) {
    logError(error, typeof req !== 'undefined' ? req : {}, { feature: 'clients' });
    res.status(500).json({ success: false, message: 'Failed to create client' });
  }
});

// PUT /api/clients/:id
router.put('/:id', validate(schemas.updateClient), async (req, res) => {
  try {
    const { name, address, city, state, postal_code, email, phone, contact_person, gst_number, monthly_rate, contract_start_date, contract_end_date, notes, is_active } = req.body;

    // Coerce is_active to boolean (SQLite returns 0/1 which round-trips through the form)
    const isActiveBool = is_active !== undefined ? Boolean(is_active) : true;

    const result = await query(
      `UPDATE clients SET name=?, address=?, city=?, state=?, postal_code=?, email=?, phone=?, contact_person=?, 
       gst_number=?, monthly_rate=?, contract_start_date=?, contract_end_date=?, notes=?, is_active=?, updated_at=CURRENT_TIMESTAMP
       WHERE id=?`,
      [name, address, city, state, postal_code, email, phone, contact_person, gst_number, monthly_rate, contract_start_date, contract_end_date || null, notes, isActiveBool, req.params.id]
    );

    if (result.rowCount === 0) {
      return res.status(404).json({ success: false, message: 'Client not found' });
    }

    // Re-fetch updated client
    const updated = await query('SELECT * FROM clients WHERE id = ?', [req.params.id]);
    
    await logAudit(req, 'clients', req.params.id, 'update', `Updated client: ${name}`);
    
    res.json({ success: true, data: updated.rows[0], message: 'Client updated successfully' });
  } catch (error) {
    logError(error, typeof req !== 'undefined' ? req : {}, { feature: 'clients' });
    logger.error('Update client error:', error);
    res.status(500).json({ success: false, message: 'Failed to update client' });
  }
});

// DELETE /api/clients/:id (soft delete)
router.delete('/:id', async (req, res) => {
  try {
    const result = await query(
      'UPDATE clients SET is_active = 0, updated_at = CURRENT_TIMESTAMP WHERE id = ?',
      [req.params.id]
    );
    if (result.rowCount === 0) {
      return res.status(404).json({ success: false, message: 'Client not found' });
    }
    
    await logAudit(req, 'clients', req.params.id, 'update', 'Deactivated client');
    
    res.json({ success: true, message: 'Client deactivated successfully' });
  } catch (error) {
    logError(error, typeof req !== 'undefined' ? req : {}, { feature: 'clients' });
    res.status(500).json({ success: false, message: 'Failed to deactivate client' });
  }
});

// DELETE /api/clients/:id/hard (hard delete)
router.delete('/:id/hard', async (req, res) => {
  try {
    const result = await query('DELETE FROM clients WHERE id = ?', [req.params.id]);
    if (result.rowCount === 0) {
      return res.status(404).json({ success: false, message: 'Client not found' });
    }
    
    await logAudit(req, 'clients', req.params.id, 'delete', 'Permanently deleted client');
    
    res.json({ success: true, message: 'Client permanently deleted' });
  } catch (error) {
    logError(error, typeof req !== 'undefined' ? req : {}, { feature: 'clients' });
    if (error.code === 'SQLITE_CONSTRAINT_FOREIGNKEY' || (error.message && error.message.includes('FOREIGN KEY'))) {
      return res.status(400).json({ success: false, message: 'Cannot delete client: linked invoices or employees exist. Please delete or reassign them first.' });
    }
    res.status(500).json({ success: false, message: 'Failed to permanently delete client' });
  }
});

// PATCH /api/clients/:id/renew
router.patch('/:id/renew', async (req, res) => {
  try {
    // Accept both naming conventions for safety
    const contract_end_date = req.body.contract_end_date || req.body.new_end_date;
    const monthly_rate = req.body.monthly_rate || req.body.new_monthly_rate;

    if (!contract_end_date) {
      return res.status(400).json({ success: false, message: 'contract_end_date is required' });
    }
    if (new Date(contract_end_date) <= new Date()) {
      return res.status(400).json({ success: false, message: 'New contract end date must be in the future.' });
    }
    const updates = ['contract_end_date = ?', 'updated_at = CURRENT_TIMESTAMP'];
    const params = [contract_end_date];
    if (monthly_rate) {
      updates.push('monthly_rate = ?');
      params.push(monthly_rate);
    }
    params.push(req.params.id);
    const result = await query(
      `UPDATE clients SET ${updates.join(', ')} WHERE id = ?`,
      params
    );
    if (result.rowCount === 0) {
      return res.status(404).json({ success: false, message: 'Client not found' });
    }
    const updated = await query('SELECT id, name, contract_end_date, monthly_rate FROM clients WHERE id = ?', [req.params.id]);
    res.json({ success: true, message: 'Contract renewed successfully', data: updated.rows[0] });
  } catch (error) {
    logError(error, typeof req !== 'undefined' ? req : {}, { feature: 'clients' });
    logger.error('Contract renewal error:', error);
    res.status(500).json({ success: false, message: 'Failed to renew contract' });
  }
});
// GET /api/clients/:id/statement
router.get('/:id/statement', async (req, res) => {
  try {
    const { from_date, to_date } = req.query;
    
    // Fetch client details
    const clientRes = await query('SELECT name, address, city, phone, email, monthly_rate FROM clients WHERE id = ?', [req.params.id]);
    if (clientRes.rows.length === 0) {
      return res.status(404).json({ success: false, message: 'Client not found' });
    }

    let dateWhere = '';
    const params = [req.params.id, req.params.id];
    if (from_date && to_date) {
      dateWhere = 'AND date >= DATE(?) AND date <= DATE(?)';
      params.push(from_date, to_date);
    }

    const statementQuery = `
      WITH statement_data AS (
        SELECT id as ref_id, invoice_number as reference, invoice_date as date, 'Invoice' as type, final_amount as debit, 0 as credit
        FROM invoices WHERE client_id = ? AND status != 'cancelled'
        UNION ALL
        SELECT p.id as ref_id, p.transaction_reference as reference, p.payment_date as date, 'Payment' as type, 0 as debit, p.amount_paid as credit
        FROM payments p JOIN invoices i ON p.invoice_id = i.id WHERE i.client_id = ?
      )
      SELECT * FROM statement_data
      WHERE 1=1 ${dateWhere}
      ORDER BY date ASC, type DESC
    `;

    const result = await query(statementQuery, params);

    // Calculate running balance
    let balance = 0;
    const transactions = result.rows.map(row => {
      balance += (parseFloat(row.debit) - parseFloat(row.credit));
      return {
        ...row,
        debit: parseFloat(row.debit),
        credit: parseFloat(row.credit),
        balance: parseFloat(balance.toFixed(2))
      };
    });

    res.json({ 
      success: true, 
      data: {
        client: clientRes.rows[0],
        period: { from: from_date, to: to_date },
        transactions,
        final_balance: parseFloat(balance.toFixed(2))
      } 
    });
  } catch (error) {
    logError(error, typeof req !== 'undefined' ? req : {}, { feature: 'clients' });
    logger.error('Statement error:', error);
    res.status(500).json({ success: false, message: 'Failed to generate statement' });
  }
});

module.exports = router;
