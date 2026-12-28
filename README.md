# Security Firm Management Software

Web ERP / SaaS platform for private security agencies managing employees, clients, attendance, payroll, GST invoicing, vouchers, bank reconciliation, and financial reporting.

**Stack:** Node.js · Express · MySQL 8+ · React (Vite)

## Prerequisites
- Node.js 20+
- MySQL 8.0+

## Local Setup

```bash
# 1. Install backend and frontend dependencies
npm install
npm install --prefix frontend

# 2. Create environment file (use a dedicated least-privilege MySQL user)
cp .env.example .env

# 3. Provision database and app user (Windows PowerShell)
./scripts/create_db.ps1 -DbName security_firm_dev -AppUser security_app -AppPassword "<strong-password>"

# 4. Run database migrations
npm run migrate

# 5. Optional: seed a local *_dev or *_test database
# SEED_DESTRUCTIVE=true DB_NAME=security_firm_dev npm run seed:dev

# 6. Build frontend and start server
npm run build:frontend
npm start
```

For development with hot reload:
- Backend: `npm run dev` (listens on `http://127.0.0.1:3000`)
- Frontend: `npm --prefix frontend run dev` (Vite on `http://localhost:5173`)

## Canonical Scripts

| Script | Purpose |
|---|---|
| `npm start` | Start Express API and serve `frontend-dist/` |
| `npm run dev` | Start backend with `node --watch` |
| `npm run build:frontend` | Build React app into `frontend-dist/` |
| `npm run build` | Alias for `build:frontend` |
| `npm run migrate` | Run pending native MySQL migrations with checksum validation |
| `npm run seed:dev` | Destructive seed (requires `SEED_DESTRUCTIVE=true` and `*_test`/`*_dev` DB) |
| `npm test` | Run Jest suite (requires `DB_NAME` containing `test`) |
| `npm run test:coverage` | Run Jest with coverage |

## Security Notes
- Private employee documents, expense receipts, and temporary imports live under `PRIVATE_UPLOAD_DIR` (never served statically). Only branding logos under `PUBLIC_ASSETS_DIR` are public.
- Refresh tokens are stored in `HttpOnly`, `SameSite=Strict` cookies (`Secure` in production).
- Never run `src/database/seed.js` or commit database dumps/backups.
- Production startup fails closed when `JWT_SECRET`, `DB_PASSWORD`, or `ALLOWED_ORIGINS` are missing or when `DB_USER` is `root`.
