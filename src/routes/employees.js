const logger = require('../utils/logger.js');
const express = require('express');
const router = express.Router();
const { query, withTransaction } = require('../database/connection');
const { authMiddleware, requirePermission } = require('../middleware/auth');
const { requirePlanLimit, withPlanQuotaLock } = require('../middleware/entitlements');
const { getCurrentCompanyId } = require('../tenancy/tenantContext');
const {
  encryptField,
  computeBlindIndex,
  isMaskedPlaceholder,
  sanitizeEmployeePii,
} = require('../utils/fieldEncryption');

function prepareEmployeePiiWrite(incoming, existing = null) {
  const fields = [
    ['aadhar_number', 'aadhar_hash'],
    ['pan_number', 'pan_hash'],
    ['bank_account_number', 'bank_account_hash'],
  ];
  const out = {};
  for (const [valCol, hashCol] of fields) {
    const raw = incoming[valCol];
    if (existing && (raw === undefined || isMaskedPlaceholder(raw))) {
      out[valCol] = existing[valCol] ?? null;
      out[hashCol] = existing[hashCol] ?? null;
    } else if (raw === null || raw === undefined || String(raw).trim() === '') {
      out[valCol] = null;
      out[hashCol] = null;
    } else {
      const clean = String(raw).trim();
      out[valCol] = encryptField(clean);
      out[hashCol] = computeBlindIndex(clean);
    }
  }
  return out;
}
const { validate, schemas } = require('../middleware/validators');
const { logError } = require('../utils/errorLogger');
const { logAudit } = require('../middleware/audit');
const exceljs = require('exceljs');
const crypto = require('crypto');
const path = require('path');
const fs = require('fs');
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
  targetDir: () => getTenantPrivateDir('employee-docs'),
  allowedTypes: ['pdf', 'jpg', 'png', 'webp'],
  maxSizeBytes: 5 * 1024 * 1024,
  prefix: 'doc',
});

const importUpload = createUploadMiddleware({
  targetDir: () => getTenantPrivateDir('tmp'),
  allowedTypes: ['xlsx'],
  maxSizeBytes: 10 * 1024 * 1024,
  prefix: 'emp_import',
});

router.use(authMiddleware);
router.use(requirePermission('manage_employees'));

// GET /api/employees
router.get('/', async (req, res) => {
  try {
    const { search, is_active, client_id, page = 1, limit = 50 } = req.query;
    let conditions = [];
    let params = [];
    let pc = 1;

    if (search) {
      conditions.push('(e.full_name LIKE ? OR e.employee_id LIKE ? OR e.phone LIKE ?)');
      params.push(`%${search}%`, `%${search}%`, `%${search}%`);
    }
    if (is_active !== undefined) {
      conditions.push('e.is_active = ?');
      params.push(is_active === 'true');
    }
    if (client_id) {
      conditions.push('e.assigned_client_id = ?');
      params.push(client_id);
    }

    const where = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
    const offset = (parseInt(page, 10) - 1) * parseInt(limit, 10);

    const result = await query(
      `SELECT e.*,
        ss.base_salary, ss.dearness_allowance, ss.house_rent_allowance, ss.pf_percentage,
        c.name as client_name,
        ss.name as salary_structure_name
       FROM employees e
       LEFT JOIN clients c ON e.assigned_client_id = c.id
       LEFT JOIN salary_structures ss ON e.salary_structure_id = ss.id
       ${where}
       ORDER BY e.is_active DESC, e.full_name ASC
       LIMIT ? OFFSET ?`,
      [...params, parseInt(limit, 10), offset]
    );

    const countResult = await query(`SELECT COUNT(*) AS count FROM employees e ${where}`, params);

    const canReveal = req.query.reveal === 'true' && (req.user.role === 'admin' || req.user.role === 'accountant');

    if (canReveal && result.rows.length > 0) {
      logger.warn(`AUDIT: User ${req.user.userId} (${req.user.role}) revealed PII for employee list.`);
      await logAudit(req, 'employees', null, 'view', `Revealed PII for employee list (${result.rows.length} rows)`);
    }

    const maskedRows = result.rows.map((emp) => sanitizeEmployeePii(emp, { reveal: canReveal }));

    res.json({
      success: true,
      data: maskedRows,
      pagination: { total: parseInt(countResult.rows[0].count), page: parseInt(page), limit: parseInt(limit) }
    });
  } catch (error) {
    logError(error, req, { feature: 'employees' });
    logger.error('Get employees error:', error);
    res.status(500).json({ success: false, message: 'Failed to fetch employees' });
  }
});

// GET /api/employees/salary-structures
router.get('/meta/salary-structures', async (req, res) => {
  try {
    const result = await query('SELECT * FROM salary_structures WHERE is_active = 1 ORDER BY base_salary ASC');
    res.json({ success: true, data: result.rows });
  } catch (error) {
    logError(error, req, { feature: 'employees' });
    res.status(500).json({ success: false, message: 'Failed to fetch salary structures' });
  }
});

// GET /api/employees/:id
router.get('/:id', async (req, res) => {
  try {
    const result = await query(
      `SELECT e.*, c.name as client_name, ss.name as salary_structure_name,
        ss.base_salary, ss.dearness_allowance, ss.house_rent_allowance, ss.other_allowances, ss.pf_percentage
       FROM employees e
       LEFT JOIN clients c ON e.assigned_client_id = c.id
       LEFT JOIN salary_structures ss ON e.salary_structure_id = ss.id
       WHERE e.id = ?`,
      [req.params.id]
    );
    if (result.rows.length === 0) {
      return res.status(404).json({ success: false, message: 'Employee not found' });
    }

    let emp = result.rows[0];
    const canReveal = req.query.reveal === 'true' && (req.user.role === 'admin' || req.user.role === 'accountant');

    if (canReveal) {
      logger.warn(`AUDIT: User ${req.user.userId} (${req.user.role}) revealed PII for employee ID ${emp.id}.`);
      await logAudit(req, 'employees', emp.id, 'view', `Revealed PII for employee #${emp.id}`);
    }
    emp = sanitizeEmployeePii(emp, { reveal: canReveal });

    res.json({ success: true, data: emp });
  } catch (error) {
    logError(error, req, { feature: 'employees' });
    res.status(500).json({ success: false, message: 'Failed to fetch employee' });
  }
});

// POST /api/employees/import
router.post('/import', requirePlanLimit('employees'), importUpload.single('file'), async (req, res) => {
  const MAX_IMPORT_ROWS = 1000;
  const BATCH_SIZE = 50;
  let filePath = null;
  try {
    if (!req.file) {
      return res.status(400).json({ success: false, message: 'No file uploaded' });
    }
    filePath = req.file.path;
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

    let skippedCount = 0;
    let dataRowCount = 0;
    const rowsToProcess = [];
    const errors = [];

    worksheet.eachRow({ includeEmpty: false }, (row, rowNumber) => {
      if (rowNumber === 1) return; // Skip headers
      dataRowCount++;
      if (dataRowCount > MAX_IMPORT_ROWS) return;

      const full_name = String(row.getCell(1).value ?? '').trim();
      const phone = String(row.getCell(2).value ?? '').trim();
      const email = String(row.getCell(3).value ?? '').trim() || null;
      const address = String(row.getCell(4).value ?? '').trim() || null;
      const city = String(row.getCell(5).value ?? '').trim() || null;
      const aadhar_number = String(row.getCell(6).value ?? '').trim() || null;
      const pan_number = String(row.getCell(7).value ?? '').trim() || null;
      const bank_account_number = String(row.getCell(8).value ?? '').trim() || null;

      if (full_name && phone) {
        rowsToProcess.push({
          rowNumber,
          full_name,
          phone,
          email,
          address,
          city,
          aadhar_number,
          pan_number,
          bank_account_number,
        });
      } else {
        skippedCount++;
        errors.push({ row: rowNumber, reason: 'Missing required full_name or phone' });
      }
    });

    if (dataRowCount > MAX_IMPORT_ROWS) {
      return res.status(400).json({
        success: false,
        message: `Workbook exceeds maximum allowed ${MAX_IMPORT_ROWS} data rows`,
      });
    }

    let importedCount = 0;
    const date_of_joining = new Date().toISOString().split('T')[0];
    const companyId = req.user?.companyId || getCurrentCompanyId();

    await withPlanQuotaLock(companyId, 'employees', rowsToProcess.length, async (tx) => {
      for (let i = 0; i < rowsToProcess.length; i += BATCH_SIZE) {
        const batch = rowsToProcess.slice(i, i + BATCH_SIZE);
        for (const data of batch) {
          try {
            const pii = prepareEmployeePiiWrite({
              aadhar_number: data.aadhar_number,
              pan_number: data.pan_number,
              bank_account_number: data.bank_account_number,
            });
            const employee_id = `EMP-${crypto.randomBytes(4).toString('hex').toUpperCase()}`;
            await tx.query(
              `INSERT INTO employees (
                 employee_id, full_name, phone, email, address, city,
                 aadhar_number, pan_number, bank_account_number,
                 aadhar_hash, pan_hash, bank_account_hash, date_of_joining
               ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
              [
                employee_id,
                data.full_name,
                data.phone,
                data.email,
                data.address,
                data.city,
                pii.aadhar_number,
                pii.pan_number,
                pii.bank_account_number,
                pii.aadhar_hash,
                pii.pan_hash,
                pii.bank_account_hash,
                date_of_joining,
              ]
            );
            importedCount++;
          } catch (rowErr) {
            skippedCount++;
            errors.push({ row: data.rowNumber, reason: rowErr.message });
          }
        }
      }
    });

    await logAudit(req, 'employees', null, 'create', `Bulk imported ${importedCount} employees`);

    res.json({
      success: true,
      message: `Successfully imported ${importedCount} employees. Skipped ${skippedCount} invalid rows.`,
      data: { imported: importedCount, skipped: skippedCount, errors: errors.slice(0, 50) }
    });
  } catch (error) {
    if (error.statusCode) {
      return res.status(error.statusCode).json({
        success: false,
        errorCode: error.errorCode || 'PLAN_LIMIT_ERROR',
        message: error.message,
      });
    }
    logger.error('Import error:', error);
    res.status(500).json({ success: false, message: 'Failed to process the import file' });
  } finally {
    removeFileSafe(filePath);
  }
});


// POST /api/employees
router.post('/', validate(schemas.createEmployee), requirePlanLimit('employees'), async (req, res) => {
  try {
    const { full_name, phone, email, date_of_birth, address, city, aadhar_number, pan_number,
      bank_account_number, bank_ifsc_code, bank_name, bank_account_holder_name,
      date_of_joining, designation = 'Watchman', salary_structure_id, assigned_client_id,
      emergency_contact_name, emergency_contact_phone, notes } = req.body;

    if (!full_name || !phone || !date_of_joining) {
      return res.status(400).json({ success: false, message: 'Name, phone, and joining date are required' });
    }

    const pii = prepareEmployeePiiWrite({ aadhar_number, pan_number, bank_account_number });
    const companyId = req.user?.companyId || getCurrentCompanyId();

    const { createdRow, employeeId: employee_id, insertId } = await withPlanQuotaLock(
      companyId,
      'employees',
      1,
      async (tx) => {
        let generatedId;
        let collision = true;
        let attempts = 0;
        while (collision && attempts < 3) {
          const randomHex = crypto.randomBytes(3).toString('hex').toUpperCase();
          generatedId = `EMP-${randomHex}`;
          const check = await tx.query('SELECT id FROM employees WHERE employee_id = ?', [generatedId]);
          if (check.rows.length === 0) collision = false;
          attempts++;
        }
        if (collision) {
          throw Object.assign(new Error('Failed to generate unique employee ID'), { statusCode: 500 });
        }

        const result = await tx.query(
          `INSERT INTO employees (employee_id, full_name, phone, email, date_of_birth, address, city,
            aadhar_number, pan_number, bank_account_number, aadhar_hash, pan_hash, bank_account_hash,
            bank_ifsc_code, bank_name, bank_account_holder_name,
            date_of_joining, designation, salary_structure_id, assigned_client_id,
            emergency_contact_name, emergency_contact_phone, notes)
           VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
          [generatedId, full_name, phone, email, date_of_birth || null, address, city,
            pii.aadhar_number, pii.pan_number, pii.bank_account_number,
            pii.aadhar_hash, pii.pan_hash, pii.bank_account_hash,
            bank_ifsc_code, bank_name, bank_account_holder_name,
            date_of_joining, designation, salary_structure_id || null, assigned_client_id || null,
            emergency_contact_name, emergency_contact_phone, notes]
        );
        const created = await tx.query('SELECT * FROM employees WHERE id = ?', [result.insertId]);
        return { createdRow: created.rows[0], employeeId: generatedId, insertId: result.insertId };
      }
    );

    await logAudit(req, 'employees', insertId, 'create', `Created employee: ${full_name} (${employee_id})`);

    res.status(201).json({
      success: true,
      data: sanitizeEmployeePii(createdRow, { reveal: false }),
      message: 'Employee created successfully',
    });
  } catch (error) {
    if (error.statusCode) {
      return res.status(error.statusCode).json({
        success: false,
        errorCode: error.errorCode || 'PLAN_LIMIT_ERROR',
        message: error.message,
      });
    }
    logError(error, req, { feature: 'employees' });
    logger.error('Create employee error:', error);
    res.status(500).json({ success: false, message: 'Failed to create employee' });
  }
});

// PUT /api/employees/:id
router.put('/:id', validate(schemas.updateEmployee), async (req, res) => {
  try {
    const { full_name, phone, email, date_of_birth, address, city, aadhar_number, pan_number,
      bank_account_number, bank_ifsc_code, bank_name, bank_account_holder_name,
      date_of_joining, designation, salary_structure_id, assigned_client_id,
      emergency_contact_name, emergency_contact_phone, notes, is_active } = req.body;

    // Coerce is_active to boolean (SQLite returns 0/1 which round-trips through the form)
    const isActiveBool = is_active === true || is_active === 1 || is_active === 'true' || is_active === '1';

    const existingRes = await query(
      'SELECT aadhar_number, pan_number, bank_account_number, aadhar_hash, pan_hash, bank_account_hash FROM employees WHERE id = ?',
      [req.params.id]
    );
    if (existingRes.rows.length === 0) {
      return res.status(404).json({ success: false, message: 'Employee not found' });
    }
    const pii = prepareEmployeePiiWrite({ aadhar_number, pan_number, bank_account_number }, existingRes.rows[0]);

    const result = await query(
      `UPDATE employees SET full_name=?, phone=?, email=?, date_of_birth=?, address=?, city=?,
        aadhar_number=?, pan_number=?, bank_account_number=?, aadhar_hash=?, pan_hash=?, bank_account_hash=?,
        bank_ifsc_code=?, bank_name=?,
        bank_account_holder_name=?, date_of_joining=?, designation=?, salary_structure_id=?,
        assigned_client_id=?, emergency_contact_name=?, emergency_contact_phone=?, notes=?,
        is_active=?, updated_at=CURRENT_TIMESTAMP
       WHERE id=?`,
      [full_name, phone, email, date_of_birth || null, address, city,
        pii.aadhar_number, pii.pan_number, pii.bank_account_number,
        pii.aadhar_hash, pii.pan_hash, pii.bank_account_hash,
        bank_ifsc_code, bank_name, bank_account_holder_name,
        date_of_joining, designation, salary_structure_id || null, assigned_client_id || null,
        emergency_contact_name, emergency_contact_phone, notes, isActiveBool,
        req.params.id]
    );

    if (result.rowCount === 0) {
      return res.status(404).json({ success: false, message: 'Employee not found' });
    }

    await logAudit(req, 'employees', req.params.id, 'update', `Updated employee: ${full_name}`);

    const updatedRes = await query('SELECT * FROM employees WHERE id = ?', [req.params.id]);
    res.json({
      success: true,
      data: sanitizeEmployeePii(updatedRes.rows[0], { reveal: false }),
      message: 'Employee updated successfully',
    });
  } catch (error) {
    logError(error, req, { feature: 'employees' });
    logger.error('Update employee error:', error);
    res.status(500).json({ success: false, message: 'Failed to update employee' });
  }
});

// DELETE /api/employees/:id
router.delete('/:id', async (req, res) => {
  try {
    const result = await query(
      'UPDATE employees SET is_active = 0, updated_at = CURRENT_TIMESTAMP WHERE id = ?',
      [req.params.id]
    );
    if (result.rowCount === 0) {
      return res.status(404).json({ success: false, message: 'Employee not found' });
    }
    
    await logAudit(req, 'employees', req.params.id, 'update', 'Deactivated employee');
    
    res.json({ success: true, message: 'Employee deactivated successfully' });
  } catch (error) {
    logError(error, req, { feature: 'employees' });
    res.status(500).json({ success: false, message: 'Failed to deactivate employee' });
  }
});

// DELETE /api/employees/:id/hard (hard delete)
router.delete('/:id/hard', async (req, res) => {
  if (req.user.role !== 'admin') {
    return res.status(403).json({ success: false, message: 'Only admins can permanently delete employees' });
  }
  try {
    const check = await query(`
      SELECT
        (SELECT COUNT(*) FROM payroll WHERE employee_id = ?) as pc,
        (SELECT COUNT(*) FROM attendance WHERE employee_id = ?) as ac
    `, [req.params.id, req.params.id]);
    if (parseInt(check.rows[0].pc) > 0 || parseInt(check.rows[0].ac) > 0) {
      return res.status(400).json({ success: false, message: 'Cannot delete employee: linked payroll or attendance records exist. Please delete them first.' });
    }
    const result = await query('DELETE FROM employees WHERE id = ?', [req.params.id]);
    if (result.rowCount === 0) {
      return res.status(404).json({ success: false, message: 'Employee not found' });
    }
    res.json({ success: true, message: 'Employee permanently deleted' });
  } catch (error) {
    logError(error, req, { feature: 'employees' });
    if (error.code === 'ER_ROW_IS_REFERENCED' || error.code === 'ER_ROW_IS_REFERENCED_2' || error.errno === 1451 || error.code === 'SQLITE_CONSTRAINT_FOREIGNKEY' || (error.message && error.message.includes('FOREIGN KEY'))) {
      return res.status(400).json({ success: false, message: 'Cannot delete employee: linked payroll or attendance records exist. Please delete them first.' });
    }
    res.status(500).json({ success: false, message: 'Failed to permanently delete employee' });
  }
});



// POST /api/employees/:id/upload-doc
router.post('/:id/upload-doc', upload.single('document'), async (req, res) => {
  const uploadedPath = req.file?.path;
  try {
    if (!req.file) {
      return res.status(400).json({ success: false, message: 'No file uploaded' });
    }

    const sigCheck = validateUploadedFile(uploadedPath, ['pdf', 'jpg', 'png', 'webp']);
    if (!sigCheck.valid) {
      removeFileSafe(uploadedPath);
      return res.status(400).json({ success: false, message: sigCheck.reason });
    }

    const empExists = await query('SELECT id FROM employees WHERE id = ?', [req.params.id]);
    if (empExists.rows.length === 0) {
      removeFileSafe(uploadedPath);
      return res.status(404).json({ success: false, message: 'Employee not found' });
    }

    const safeDisplayName = path.basename(req.file.originalname || 'document');
    const result = await query(
      'INSERT INTO employee_documents (employee_id, file_name, file_path) VALUES (?, ?, ?)',
      [req.params.id, safeDisplayName, req.file.filename]
    );
    const createdDoc = await query(
      'SELECT id, employee_id, file_name, uploaded_at FROM employee_documents WHERE id = ?',
      [result.insertId]
    );

    await logAudit(req, 'employee_documents', result.insertId || null, 'create', `Uploaded document for employee ${req.params.id}`);

    res.status(201).json({ success: true, message: 'Document uploaded successfully', data: createdDoc.rows[0] });
  } catch (error) {
    removeFileSafe(uploadedPath);
    logError(error, req, { feature: 'employees' });
    logger.error('Upload document error:', error);
    res.status(500).json({ success: false, message: error.message || 'Failed to upload document' });
  }
});

// GET /api/employees/:id/docs
router.get('/:id/docs', async (req, res) => {
  try {
    const result = await query(
      'SELECT id, file_name, uploaded_at FROM employee_documents WHERE employee_id = ? ORDER BY uploaded_at DESC',
      [req.params.id]
    );
    res.json({ success: true, data: result.rows });
  } catch (error) {
    logError(error, req, { feature: 'employees' });
    res.status(500).json({ success: false, message: 'Failed to fetch documents' });
  }
});

// GET /api/employees/:id/docs/:docId/download
router.get('/:id/docs/:docId/download', async (req, res) => {
  try {
    const result = await query(
      'SELECT id, file_path, file_name FROM employee_documents WHERE id = ? AND employee_id = ?',
      [req.params.docId, req.params.id]
    );
    if (result.rows.length === 0) return res.status(404).json({ success: false, message: 'Document not found' });

    const storedName = result.rows[0].file_path;
    const docsDir = getTenantPrivateDir('employee-docs');
    let file = resolveSafePath(docsDir, storedName);
    if (!file || !fs.existsSync(file)) {
      if (isMultiTenantEnabled()) {
        return res.status(404).json({ success: false, message: 'File missing on disk' });
      }
      // Fallback for pre-migration single-tenant files only; never exposed over HTTP.
      const legacyDir = path.join(process.env.UPLOAD_DIR || path.join(process.cwd(), 'uploads'), 'docs');
      const legacyCandidate = resolveSafePath(legacyDir, path.basename(String(storedName || '')));
      if (legacyCandidate && fs.existsSync(legacyCandidate)) {
        file = legacyCandidate;
      } else {
        return res.status(404).json({ success: false, message: 'File missing on disk' });
      }
    }

    await logAudit(req, 'employee_documents', result.rows[0].id, 'view', `Downloaded document ${result.rows[0].id} for employee ${req.params.id}`);
    return sendPrivateFile(res, file, result.rows[0].file_name);
  } catch (e) {
    logError(e, req, { feature: 'employees' });
    res.status(500).json({ success: false, message: 'Failed to download document' });
  }
});

module.exports = router;
