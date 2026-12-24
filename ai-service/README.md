# TeamPilot AI — AI Service (Future FastAPI Service)

This directory is reserved for the future **Python FastAPI** service that will handle:
- Document ingestion and RAG (Retrieval-Augmented Generation)
- AI Assistant orchestration
- Machine learning tasks (e.g., task prioritization, risk detection)

## Current Status
**Foundation placeholder only.** No AI libraries, LLM SDKs, vector databases, or RAG pipelines have been installed or built yet.

## Planned Structure
```text
ai-service/
  app/
    __init__.py
    main.py          # Future FastAPI application entry point
  requirements.txt   # Commented list of planned dependencies
  .env.example       # Placeholder environment configuration
  README.md
```

## Next Steps (When Approved)
1. Create a Python virtual environment (`python -m venv .venv`).
2. Activate it on Windows PowerShell: `.venv\Scripts\Activate.ps1`.
3. Uncomment and install FastAPI + Uvicorn in `requirements.txt`.
4. Add a `GET /health` endpoint and connect it through the Express backend.
