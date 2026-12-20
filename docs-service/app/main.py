"""Document service. No database access: it reads files, suggests values, reports to the API."""
from fastapi import FastAPI

app = FastAPI(title="document-service")


@app.get("/health")
def health() -> dict:
    return {"ok": True}

# POST /extract and the callback to the API come next (see docs/03-LLD.md, section 7).
