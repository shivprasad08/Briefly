# Getting Started

Briefly is a RAG document assistant: a Next.js 14 frontend and a FastAPI backend on
PostgreSQL + pgvector. Embeddings are computed **locally and for free** with
[fastembed](https://github.com/qdrant/fastembed) (`BAAI/bge-small-en-v1.5`, 384 dimensions,
ONNX Runtime, no GPU or torch). Groq's free tier is the only external API (chat, summaries,
reranking). All commands below are PowerShell, run from the repository root
(`E:\Projects\summary`) unless a step says otherwise.

> The venv's `.exe` launchers may be stale if the folder was moved, so always use
> `python -m pip`, `python -m pytest` and `python -m uvicorn`.

## Prerequisites

- Python 3.11, Node.js 18+, Docker Desktop (running)
- A Groq API key (https://console.groq.com, free tier). No other paid or keyed service is needed.

### Embedding model: download size and memory

- The first upload, chat, or `reingest.py` run downloads the model **once** (about 65 MB of
  ONNX and tokenizer files, roughly 10 s on a normal connection) into `backend\.models\`.
  After that it loads from disk in under a second. Docker images download it at build time.
- With the model loaded, the backend needs roughly **300-500 MB of RAM** (measured about
  280 MB on Windows right after embedding; budget more under load). On free hosting, pick a
  plan with at least 512 MB.
- If the model can't be downloaded (for example, offline on the first run), upload and chat
  return 503 "Embedding model unavailable: ..." and nothing is saved.

## 1. Configure the backend

```powershell
Copy-Item backend\.env.example backend\.env
notepad backend\.env   # set GROQ_API_KEY and SECRET_KEY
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
python -m pip install -r backend\requirements.txt
```

## 4. Create and migrate the database

```powershell
cd backend
python init_db.py      # creates any missing tables and lists them
python migrate_db.py   # idempotent; a second run prints "No changes needed"
```

If `migrate_db.py` reports chunks without page numbers or without embeddings, rebuild them
from the stored PDFs with the local model. This happens with older data, and after changing
`EMBEDDING_MODEL`, which resizes the vector column and clears the old vectors:

```powershell
python reingest.py --all          # or: python reingest.py --session 12
```

## 5. Start the backend

```powershell
cd backend
python -m uvicorn main:app --host 0.0.0.0 --port 8000 --reload
```

Or double-click `backend\start.bat`. The embedding model loads on first use, and the log
shows one line with the model, its dimension (384) and the load time.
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

Unit tests (SQLite, with embeddings and Groq mocked: no model download, no Docker). From the repo root:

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

The `slow` test loads the real embedding model (downloading it on the first run). It checks
the dimension, and that paraphrases score closer than unrelated sentences:

```powershell
$env:RUN_SLOW="1"; python -m pytest -m slow; Remove-Item Env:RUN_SLOW
```

## Troubleshooting

| Symptom | Fix |
|---|---|
| `Briefly needs PostgreSQL with pgvector...` at startup | Point `DATABASE_URL` in `backend\.env` at `postgresql+asyncpg://...` |
| Upload or chat returns 503 "Embedding model unavailable: ..." | The model couldn't download or load. Check internet access on the first run, or delete `backend\.models\` and retry |
| Chat finds nothing after changing `EMBEDDING_MODEL` | Run `python migrate_db.py`, then `python reingest.py --all` |
| `type "vector" does not exist` | The database image lacks pgvector; use `pgvector/pgvector:pg15` |
| Port 5432 already in use | Stop the other Postgres container or service, then `docker compose up -d postgres` |
