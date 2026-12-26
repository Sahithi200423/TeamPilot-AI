# Database Setup Guide (Step 2A)

The Prisma schema lives at `backend/prisma/schema.prisma`.

## 1. Start PostgreSQL
You can use either:
- **Local PostgreSQL** (detected: portable PostgreSQL 17 `psql.exe` on your machine), **or**
- **Docker Desktop** (run a local Postgres container, keeping your password private in `backend/.env`).

## 2. Configure `backend/.env`
Copy the template and replace placeholders with your local database credentials:

```powershell
Copy-Item backend\.env.example backend\.env
```

Never commit `backend/.env` to Git.

## 3. Validate & Generate Prisma Client
```powershell
cd backend
npm run prisma:validate
npm run prisma:generate
```

## 4. Run Your First Migration (Once PostgreSQL Is Running)
```powershell
cd backend
npm run prisma:migrate:dev -- --name init_core_schema
```

## 5. Apply Supplementary PostgreSQL Index
After the initial migration creates the `invitations` table, run:
```text
database/sql/001_pending_invitation_index.sql
```
This prevents duplicate `PENDING` invitations for the same lowercase email inside one organization.
