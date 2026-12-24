# TeamPilot AI — Architecture Overview (Initial Foundation)

This document explains how the current foundation is organized and how future components will plug in.

## Current Architecture

```text
Browser (React + TypeScript + Vite)
   http://localhost:5173
          |
          |  HTTP GET /api/health
          v
Backend API (Node.js + Express + TypeScript)
   http://localhost:5000
```

## Future Planned Architecture

- **Frontend (`frontend/`)**: Multi-tenant SaaS dashboard with auth, workspaces, projects, tasks, and AI chat UI.
- **Backend (`backend/`)**: REST API gateway handling authentication, RBAC, tenant isolation, business logic, and proxying to AI/automation services.
- **Database (`database/`)**: Relational database (e.g., PostgreSQL) with strict tenant separation.
- **AI Service (`ai-service/`)**: Python FastAPI microservice for RAG, embeddings, and ML predictions.
- **Automation (`automation/`)**: Background workers and workflow rules.

## Security Principles Built In
- Real `.env` files are ignored by `.gitignore`.
- Only `.env.example` templates are committed.
- CORS origins are controlled via environment variables (`CORS_ORIGIN`).
- Error responses hide stack traces outside `development` mode.
