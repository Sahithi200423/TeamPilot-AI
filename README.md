# TeamPilot AI

**TeamPilot AI** is a multi-tenant SaaS application foundation designed to grow into a full platform with AI assistance, RAG (Retrieval-Augmented Generation), machine learning, and workflow automation.

> **Current Phase:** Initial Foundation (Frontend dashboard shell + Express REST API + frontend-to-backend health connection + prepared placeholder folders for future services).

---

## Technology Stack

| Layer | Technology | Status |
| --- | --- | --- |
| Frontend | React, TypeScript, Vite, modern responsive CSS | Active |
| Backend | Node.js, Express, TypeScript, CORS, dotenv | Active |
| AI Service | Python FastAPI (structure prepared, no AI libs yet) | Placeholder |
| Automation | Workflow automation definitions | Placeholder |
| Database | Multi-tenant relational schema & migrations | Placeholder |

---

## Folder Structure

```text
TeamPilot-AI/
├── frontend/          # React + TypeScript + Vite SaaS dashboard
│   ├── src/
│   │   ├── components/
│   │   ├── services/
│   │   ├── styles/
│   │   ├── App.tsx
│   │   └── main.tsx
│   ├── .env.example
│   ├── index.html
│   ├── package.json
│   ├── tsconfig.json
│   └── vite.config.ts
├── backend/           # Node.js + Express + TypeScript REST API
│   ├── src/
│   │   ├── config/
│   │   ├── middleware/
│   │   ├── routes/
│   │   ├── app.ts
│   │   └── server.ts
│   ├── .env.example
│   ├── package.json
│   └── tsconfig.json
├── ai-service/        # Prepared placeholder for future Python FastAPI service
├── automation/        # Future workflow automation definitions
├── database/          # Future multi-tenant database schemas and migrations
├── docs/              # Architecture overview and notes
├── tests/             # Verification smoke tests
├── .env.example       # Root environment variable reference (no secrets)
├── .gitignore
└── README.md
```

---

## Prerequisites

Tested with:
- **Windows 11**
- **Node.js** `v24.18.1`
- **npm** `11.16.0`
- **Python** `3.14.6` (for future `ai-service/`)
- **Git** `2.54.0`

---

## Installation

Open PowerShell inside `TeamPilot-AI/`:

```powershell
# 1. Install backend dependencies
cd backend
npm install

# 2. Install frontend dependencies
cd ..\frontend
npm install
```

*(Optional)* If you want to customize ports or URLs, copy the example env files:
```powershell
Copy-Item backend\.env.example backend\.env
Copy-Item frontend\.env.example frontend\.env
```
Do **not** commit `.env` files to Git. They are already ignored in `.gitignore`.

---

## How to Run

Open **two** PowerShell terminals so both servers run at the same time.

### Terminal 1 — Start Backend API
```powershell
cd backend
npm run dev
```
- Runs at: `http://localhost:5000`
- Health endpoint: `http://localhost:5000/api/health`

Expected JSON response from `GET /api/health`:
```json
{
  "status": "ok",
  "message": "Backend Connected Successfully",
  "service": "teampilot-ai-backend",
  "environment": "development",
  "timestamp": "...",
  "uptimeSeconds": 1.23
}
```

### Terminal 2 — Start Frontend Dashboard
```powershell
cd frontend
npm run dev
```
- Runs at: `http://localhost:5173`
- On the **Dashboard** page, you should see a green status badge displaying **"Backend Connected Successfully"**.

---

## TypeScript Checks & Production Builds

```powershell
# Backend
cd backend
npm run typecheck
npm run build

# Frontend
cd frontend
npm run typecheck
npm run build
```

---

## Smoke Testing

With the backend running in Terminal 1, open another terminal at the project root and run:

```powershell
node tests/verify-health.mjs
```

---

## Next Planned Phases (Not Built Yet)
- Authentication & multi-tenant workspaces (organizations, roles, RBAC)
- PostgreSQL database integration
- CRUD APIs for Projects, Tasks, and Team members
- Python FastAPI `ai-service/` with RAG & ML capabilities
- Workflow automation engine
