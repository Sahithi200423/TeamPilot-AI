"""TeamPilot AI — AI Service placeholder.

This file prepares the entry point for a future FastAPI service.
No third-party packages (FastAPI, Uvicorn, AI/ML libraries) are imported yet.

When the AI phase begins, this module will expose a FastAPI `app` instance
with endpoints such as GET /health, RAG query endpoints, and ML inference routes.
"""

SERVICE_NAME = "teampilot-ai-service"
STATUS = "placeholder"


def describe_service() -> dict[str, str]:
    """Return basic metadata without requiring external dependencies."""
    return {
        "service": SERVICE_NAME,
        "status": STATUS,
        "note": "FastAPI service is not initialized yet.",
    }


if __name__ == "__main__":
    print(describe_service())
