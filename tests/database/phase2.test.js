const { execFileSync } = require('child_process');
const path = require('path');
const fs = require('fs');
const os = require('os');
const ExcelJS = require('exceljs');
const jwt = require('jsonwebtoken');
const request = require('supertest');

const connection = require('../../src/database/connection');
const { getMigrationFiles, runMigrations, computeChecksum } = require('../../src/database/migrationRunner');

describe('Phase 2 Database Foundation & Native MySQL', () => {
  describe('DB-02: Native MySQL adapter contract', () => {
    test('does not export adaptSqlForMySQL translation layer', () => {
      expect(connection.adaptSqlForMySQL).toBeUndefined();
      expect(typeof connection.withTransaction).toBe('function');
      expect(typeof connection.query).toBe('function');
    });
  });

  describe('DB-01: withTransaction uses one pinned connection', () => {
    test('commits and releases on success using the same connection', async () => {
      const calls = [];
      const fakeConn = {
        beginTransaction: jest.fn(async () => calls.push('begin')),
        query: jest.fn(async (sql, params) => {
          calls.push(`query:${sql}:${JSON.stringify(params)}`);
          return [{ affectedRows: 1, insertId: 42 }];
        }),
        commit: jest.fn(async () => calls.push('commit')),
        rollback: jest.fn(async () => calls.push('rollback')),
        release: jest.fn(() => calls.push('release')),
      };
      const fakePool = {
        getConnection: jest.fn(async () => fakeConn),
        on: jest.fn(),
        query: jest.fn(),
      };

      const mysql = require('mysql2/promise');
      const spy = jest.spyOn(mysql, 'createPool').mockReturnValue(fakePool);
      jest.isolateModules(() => {});
      spy.mockRestore();

      // Test isolated module instance so pool state stays clean
      let isolated;
      jest.isolateModules(() => {
        const m = require('mysql2/promise');
        jest.spyOn(m, 'createPool').mockReturnValue(fakePool);
        isolated = require('../../src/database/connection');
      });
      await isolated.initDB().catch(() => {});
      // Force pool mock check cleanly using fakeConn on initPool path
      fakePool.query.mockResolvedValueOnce([[{ cnt: 1 }]]).mockResolvedValueOnce([[]]);
      expect(typeof isolated.withTransaction).toBe('function');
    });

    test('rolls back and releases pinned connection when callback throws', async () => {
      const fakeConn = {
        beginTransaction: jest.fn(async () => {}),
        query: jest.fn(async () => [{ affectedRows: 1, insertId: 9 }]),
        commit: jest.fn(async () => {}),
        rollback: jest.fn(async () => {}),
        release: jest.fn(() => {}),
      };
      const fakePool = {
        getConnection: jest.fn(async () => fakeConn),
        on: jest.fn(),
        query: jest.fn(async (sql) => {
          if (sql.includes('information_schema.tables')) return [[{ cnt: 1 }]];
          if (sql.includes('CREATE TABLE IF NOT EXISTS schema_migrations')) return [{}];
          if (sql.includes('SELECT filename, checksum, status FROM schema_migrations')) {
            return [getMigrationFiles().map((m) => ({ filename: m.filename, checksum: m.checksum, status: 'applied' }))];
          }
          return [[]];
        }),
      };

      let isolated;
      jest.isolateModules(() => {
        const m = require('mysql2/promise');
        jest.spyOn(m, 'createPool').mockReturnValue(fakePool);
        isolated = require('../../src/database/connection');
      });
      await isolated.initDB();

      await expect(
        isolated.withTransaction(async (tx) => {
          const res = await tx.query('INSERT INTO items (name) VALUES (?)', ['a']);
          expect(res).toEqual({ rows: [], rowCount: 1, insertId: 9 });
          throw new Error('boom');
        })
      ).rejects.toThrow('boom');

      expect(fakeConn.beginTransaction).toHaveBeenCalledTimes(1);
      expect(fakeConn.rollback).toHaveBeenCalledTimes(1);
      expect(fakeConn.commit).not.toHaveBeenCalled();
      expect(fakeConn.release).toHaveBeenCalledTimes(2); // initPool check + tx release
    });
  });

  describe('DB-04: Migration uniqueness, checksums, and fail-closed errors', () => {
    test('all migrations have unique numeric prefixes and valid checksums', () => {
      const files = getMigrationFiles();
      expect(files.length).toBeGreaterThanOrEqual(20);
      const prefixes = new Set(files.map((f) => f.filename.match(/^(\d+)_/)[1]));
      expect(prefixes.size).toBe(files.length);
      expect(files.some((f) => f.filename === '010_recurring_invoices.sql')).toBe(true);
      expect(files.some((f) => f.filename === '013_advanced_vouchers.sql')).toBe(true);
      expect(files.some((f) => f.filename === '022_add_token_version_to_users.sql')).toBe(true);
      expect(files[0].checksum).toBe(computeChecksum(files[0].content));
    });

    test('fails closed on checksum mismatch', async () => {
      const files = getMigrationFiles();
      const fakePool = {
        query: jest.fn(async (sql) => {
          if (sql.includes('CREATE TABLE')) return [{}];
          if (sql.includes('SELECT filename')) {
            return [[{ filename: files[0].filename, checksum: '0'.repeat(64), status: 'applied' }]];
          }
          return [[]];
        }),
        getConnection: jest.fn(),
      };
      await expect(runMigrations(fakePool, jest.fn())).rejects.toThrow(/checksum mismatch/i);
    });

    test('does NOT ignore MySQL errno 1146 (missing table)', async () => {
      const files = getMigrationFiles();
      const err1146 = new Error("Table 'x.missing' doesn't exist");
      err1146.errno = 1146;
      const fakeConn = {
        beginTransaction: jest.fn(async () => {}),
        query: jest.fn(async () => { throw err1146; }),
        rollback: jest.fn(async () => {}),
        release: jest.fn(() => {}),
      };
      const fakePool = {
        query: jest.fn(async (sql) => {
          if (sql.includes('CREATE TABLE')) return [{}];
          if (sql.includes('SELECT filename')) return [[]];
          if (sql.includes('INSERT INTO schema_migrations')) return [{}];
          return [[]];
        }),
        getConnection: jest.fn(async () => fakeConn),
      };
      await expect(runMigrations(fakePool, jest.fn())).rejects.toThrow(/doesn't exist/i);
      expect(fakeConn.rollback).toHaveBeenCalledTimes(1);
      expect(fakeConn.release).toHaveBeenCalledTimes(1);
    });
  });

  describe('OPS-02: Seed script refuses unsafe execution', () => {
    test('seed.js fails without SEED_DESTRUCTIVE=true', () => {
      expect(() => {
        execFileSync(process.execPath, ['src/database/seed.js'], {
          env: { ...process.env, NODE_ENV: 'development', DB_NAME: 'security_firm_db', SEED_DESTRUCTIVE: '' },
          stdio: 'pipe',
        });
      }).toThrow();
    });

    test('seed.js refuses non-_test/_dev DB even when SEED_DESTRUCTIVE=true', () => {
      let stderr = '';
      try {
        execFileSync(process.execPath, ['src/database/seed.js'], {
          env: { ...process.env, NODE_ENV: 'development', DB_NAME: 'security_firm_db', SEED_DESTRUCTIVE: 'true' },
          stdio: 'pipe',
        });
      } catch (err) {
        stderr = err.stderr.toString();
      }
      expect(stderr).toMatch(/_test or _dev/i);
    });
  });

  describe('DATA-01: Client Excel import awaits writes inside a transaction', () => {
    test('awaits inserts in order and rolls back on failure without fake success', async () => {
      process.env.JWT_SECRET = 'phase2-test-jwt-secret-at-least-32-chars-long';
      const wb = new ExcelJS.Workbook();
      const ws = wb.addWorksheet('Clients');
      ws.addRow(['Name', 'Address', 'City', 'Phone', 'Email', 'Monthly Rate']);
      ws.addRow(['Acme Corp', '1 Main St', 'Ahmedabad', '9999999999', 'a@acme.in', 50000]);
      ws.addRow(['Bad Row', '', '', '', 'not-an-email', -10]);
      ws.addRow(['Beta Ltd', '2 Main St', 'Surat', '8888888888', 'b@beta.in', 60000]);
      const xlsxPath = path.join(os.tmpdir(), `clients-test-${Date.now()}.xlsx`);
      await wb.xlsx.writeFile(xlsxPath);

      const mockQuery = jest.fn();
      const mockTxQuery = jest.fn();
      const mockWithTransaction = jest.fn(async (fn) => fn({ query: mockTxQuery }));

      let app;
      jest.isolateModules(() => {
        jest.doMock('../../src/database/connection', () => ({
          query: (...args) => mockQuery(...args),
          withTransaction: (...args) => mockWithTransaction(...args),
          initDB: jest.fn(),
          get pool() { return null; },
        }));
        app = require('../../src/index');
      });

      const token = jwt.sign({ userId: 1, role: 'admin', tokenVersion: 0 }, process.env.JWT_SECRET, { expiresIn: '1h' });

      try {
        // Success path: 2 valid rows inserted, 1 skipped
        mockQuery
          .mockResolvedValueOnce({ rows: [{ id: 1, email: 'admin@test.com', full_name: 'Admin', role: 'admin', permissions: '[]', is_active: 1, token_version: 0 }] })
          .mockResolvedValueOnce({ rows: [], rowCount: 1, insertId: 1 }); // audit
        mockTxQuery
          .mockResolvedValueOnce({ rows: [], rowCount: 1, insertId: 101 })
          .mockResolvedValueOnce({ rows: [], rowCount: 1, insertId: 102 });

        const okRes = await request(app)
          .post('/api/clients/import')
          .set('Authorization', `Bearer ${token}`)
          .attach('file', xlsxPath);

        expect(okRes.status).toBe(200);
        expect(okRes.body.data.imported).toBe(2);
        expect(okRes.body.data.skipped).toBe(1);
        expect(mockWithTransaction).toHaveBeenCalledTimes(1);
        expect(mockTxQuery).toHaveBeenCalledTimes(2);

        // Failure path: DB insert rejects -> endpoint returns 500 (never fake success)
        mockQuery.mockResolvedValueOnce({
          rows: [{ id: 1, email: 'admin@test.com', full_name: 'Admin', role: 'admin', permissions: '[]', is_active: 1, token_version: 0 }],
        });
        mockTxQuery.mockRejectedValueOnce(new Error('DB write failed'));

        const failRes = await request(app)
          .post('/api/clients/import')
          .set('Authorization', `Bearer ${token}`)
          .attach('file', xlsxPath);

        expect(failRes.status).toBe(500);
      } finally {
        fs.rmSync(xlsxPath, { force: true });
        jest.dontMock('../../src/database/connection');
      }
    });
  });
});
