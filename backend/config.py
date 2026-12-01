"""
Development environment configuration.
Load this to set up environment variables for local development.
"""

import os
from pathlib import Path
from dotenv import load_dotenv

# Directory containing this file (backend/). All relative paths resolve against
# it, never against the process working directory.
BACKEND_DIR = Path(__file__).resolve().parent

# Load .env file from backend directory
load_dotenv(BACKEND_DIR / ".env")


def env(name: str, default: str = "") -> str:
    """An environment variable, with blank values treated as unset (hosting dashboards
    may define a variable with an empty value)."""
    value = os.getenv(name)
    return default if value is None or not value.strip() else value.strip()

# Validate required environment variables
# Switching back to Groq; require GROQ_API_KEY
REQUIRED_VARS = ["GROQ_API_KEY"]

missing_vars = [var for var in REQUIRED_VARS if not os.getenv(var)]
if missing_vars:
    print(f"[!] Missing environment variables: {', '.join(missing_vars)}")
    print("    Please create a .env file in backend/ with these variables:")
    for var in missing_vars:
        print(f"    {var}=your_value_here")

# Database
DATABASE_URL = env(
    "DATABASE_URL",
    "postgresql+asyncpg://assistant_user:secure_password_123@localhost:5432/meeting_assistant"
)

# Groq LLM
GROQ_API_KEY = env("GROQ_API_KEY")
GROQ_MODEL = env("GROQ_MODEL", "openai/gpt-oss-20b")
# Reasoning effort for reasoning models (gpt-oss: low|medium|high).
# Set to an empty string for non-reasoning models (e.g. llama-3.1-8b-instant).
GROQ_REASONING_EFFORT = os.getenv("GROQ_REASONING_EFFORT", "low").strip()

# Database connection pool, sized for a small hosted Postgres (Supabase free tier).
DB_POOL_SIZE = int(env("DB_POOL_SIZE", "3"))
DB_MAX_OVERFLOW = int(env("DB_MAX_OVERFLOW", "2"))
# SSL to the database: "require", "disable", or "auto" (require unless the host is local).
DATABASE_SSL = env("DATABASE_SSL", "auto").strip().lower()

# Browser origins allowed to call the API (comma-separated). "*" allows any origin
# and then never sends credentials. Auth uses bearer tokens, not cookies.
ALLOWED_ORIGINS = [
    origin.strip().rstrip("/")
    for origin in env("ALLOWED_ORIGINS", "http://localhost:3000").split(",")
    if origin.strip()
]

# Uploaded PDF storage.
#   local:    files under STORAGE_DIR (development; a container's disk is ephemeral)
#   supabase: Supabase Storage, private bucket SUPABASE_BUCKET, via the service-role key
STORAGE_BACKEND = env("STORAGE_BACKEND", "local").strip().lower()
if STORAGE_BACKEND not in ("local", "supabase"):
    print(f"[!] STORAGE_BACKEND={STORAGE_BACKEND!r} is not 'local' or 'supabase'; using 'local'.")
    STORAGE_BACKEND = "local"
# Relative values resolve against backend/.
STORAGE_DIR = Path(env("STORAGE_DIR", "storage"))
if not STORAGE_DIR.is_absolute():
    STORAGE_DIR = BACKEND_DIR / STORAGE_DIR
STORAGE_DIR = STORAGE_DIR.resolve()
SUPABASE_URL = env("SUPABASE_URL", "").strip().rstrip("/")
SUPABASE_SERVICE_ROLE_KEY = env("SUPABASE_SERVICE_ROLE_KEY", "").strip()
SUPABASE_BUCKET = env("SUPABASE_BUCKET", "documents").strip()

# Uploads: if indexing (embeddings + summary) takes longer than this, the upload
# returns 202 and indexing finishes in the background; the client polls.
INDEX_SYNC_TIMEOUT = float(env("INDEX_SYNC_TIMEOUT", "25"))

# Embeddings run locally (fastembed / ONNX). The vector size comes from the
# model (see embeddings.EMBEDDING_DIM). Changing the model needs migrate_db.py
# followed by reingest.py --all.
EMBEDDING_MODEL = env("EMBEDDING_MODEL", "BAAI/bge-small-en-v1.5").strip()

# Chunking
CHUNK_SIZE = 1000
CHUNK_OVERLAP = 200
RETRIEVAL_K = 5

# LLM Parameters
LLM_TEMPERATURE = 0.7

# Hybrid Retrieval Config (env vars with defaults)
ENABLE_SPARSE = env("ENABLE_SPARSE", "true").lower() == "true"
RRF_K = int(env("RRF_K", "60"))
CANDIDATE_COUNT = int(env("CANDIDATE_COUNT", "20"))
# Chunks sent to the LLM per question.
FINAL_TOP_N = int(env("FINAL_TOP_N", "6"))

# Reranking runs locally (fastembed cross-encoder), never through the LLM.
#   local: rerank the RRF candidates with RERANKER_MODEL
#   none:  keep the RRF order
RERANKER = env("RERANKER", "local").strip().lower()
if RERANKER not in ("local", "none"):
    print(f"[!] RERANKER={RERANKER!r} is not 'local' or 'none'; using 'local'.")
    RERANKER = "local"
RERANKER_MODEL = env("RERANKER_MODEL", "Xenova/ms-marco-MiniLM-L-6-v2").strip()

# ONNX Runtime threads per model (1 on a 0.1-CPU host) and passages per embedding batch.
MODEL_THREADS = int(env("MODEL_THREADS", "1"))
EMBED_BATCH_SIZE = int(env("EMBED_BATCH_SIZE", "8"))
# Where model files live. The Docker image bakes both models in at build time.
MODEL_CACHE_DIR = Path(env("MODEL_CACHE_DIR", str(BACKEND_DIR / ".models"))).resolve()

# LLM budget (Groq free tier: 8,000 tokens/minute for gpt-oss-20b).
# Each source sent with a question is trimmed to this many characters around the match.
CHAT_SOURCE_CHARS = int(env("CHAT_SOURCE_CHARS", "1200"))
# max_tokens includes the model's (hidden) reasoning tokens.
ANSWER_MAX_TOKENS = int(env("ANSWER_MAX_TOKENS", "600"))
SUMMARY_INPUT_CHARS = int(env("SUMMARY_INPUT_CHARS", "6000"))
SUMMARY_MAX_WORDS = int(env("SUMMARY_MAX_WORDS", "180"))
SUMMARY_MAX_TOKENS = int(env("SUMMARY_MAX_TOKENS", "600"))
# A 429 is retried once in the same request only if Groq asks to wait this long or less.
LLM_RETRY_MAX_WAIT = float(env("LLM_RETRY_MAX_WAIT", "10"))
# Connection errors and 5xx from Groq are retried once after this many seconds.
LLM_TRANSIENT_BACKOFF = float(env("LLM_TRANSIENT_BACKOFF", "1"))

print("[OK] Environment configured successfully")
