# Getting Started

Briefly is a RAG document assistant: a Next.js 14 frontend and a FastAPI backend on
PostgreSQL + pgvector, with Mistral embeddings and a Groq LLM. All commands below are
PowerShell, run from the repository root (`E:\Projects\summary`) unless a step says otherwise.

## Prerequisites

- Python 3.11, Node.js 18+, Docker Desktop (running)
- A Groq API key (https://console.groq.com)
- A Mistral API key with an active plan (https://console.mistral.ai). The free
  "Experiment" plan works but allows about 1 request per second.

## 1. Configure the backend

```powershell
Copy-Item backend\.env.example backend\.env
notepad backend\.env   # set GROQ_API_KEY, MISTRAL_API_KEY and SECRET_KEY
```

`DATABASE_URL` must use `postgresql+asyncpg://`. The backend refuses to start on anything
else; SQLite is only used by the unit tests.

## 2. Start PostgreSQL

```powershell
docker compose up -d postgres
docker compose ps          # wait until briefly_db shows "healthy"
```

This starts `briefly_db` (pgvector/pgvector:pg15) on port 5432 with a persistent volume.

## 3. Install Python dependencies

```powershell
python -m venv .venv
.\.venv\Scripts\Activate.ps1
pip install -r backend\requirements.txt
```

## 4. Create and migrate the database

```powershell
cd backend
python init_db.py      # creates any missing tables and lists them
python migrate_db.py   # idempotent; a second run prints "No changes needed"
```

If `migrate_db.py` reports chunks without page numbers (data from before per-page
chunking), rebuild them from the stored PDFs:

```powershell
python reingest.py --all          # or: python reingest.py --session 12
```

## 5. Start the backend

```powershell
cd backend
python -m uvicorn main:app --host 0.0.0.0 --port 8000 --reload
```

Or double-click `backend\start.bat`. On startup the log shows one line with the live
`mistral-embed` embedding size (expected: 1024), or a clear error if the key has no plan.
Uploaded PDFs are stored under `backend\storage\{session_id}\` (override with `STORAGE_DIR`).

Check it: open http://localhost:8000/health and http://localhost:8000/docs.

## 6. Start the frontend

```powershell
cd frontend
npm install
npm run dev
```

Open http://localhost:3000.

## 7. Run the tests

Unit tests (SQLite, Mistral and Groq mocked; no Docker needed). From the repo root:

```powershell
.\.venv\Scripts\Activate.ps1
python -m pytest
```

The Postgres integration tests are skipped unless `TEST_DATABASE_URL` is set. They use a
throwaway container (`briefly_db_test`, port 5433, data in RAM) and wipe its `public`
schema before every test. They refuse to run against the dev database.

```powershell
docker compose up -d postgres-test
$env:TEST_DATABASE_URL="postgresql+asyncpg://assistant_user:secure_password_123@localhost:5433/meeting_assistant"
python -m pytest -m postgres
Remove-Item Env:TEST_DATABASE_URL
docker compose stop postgres-test   # optional; its data disappears when it stops
```

## Troubleshooting

| Symptom | Fix |
|---|---|
| `Briefly needs PostgreSQL with pgvector...` at startup | Point `DATABASE_URL` in `backend\.env` at `postgresql+asyncpg://...` |
| Upload or chat returns 502 "Mistral API key is invalid or has no active plan" | Activate a plan for the key in the Mistral console, or fix `MISTRAL_API_KEY` |
| Upload or chat returns 502 about the Mistral rate limit | The free plan allows ~1 request/s; wait and retry, or raise `MISTRAL_MIN_INTERVAL_SECONDS` |
| `type "vector" does not exist` | The database image lacks pgvector; use `pgvector/pgvector:pg15` |
| Port 5432 already in use | Stop the other Postgres container or service, then `docker compose up -d postgres` |
