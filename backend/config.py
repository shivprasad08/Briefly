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
DATABASE_URL = os.getenv(
    "DATABASE_URL",
    "postgresql+asyncpg://assistant_user:secure_password_123@localhost:5432/meeting_assistant"
)

# Groq LLM
GROQ_API_KEY = os.getenv("GROQ_API_KEY")
GROQ_MODEL = os.getenv("GROQ_MODEL", "openai/gpt-oss-20b")
# Reasoning effort for reasoning models (gpt-oss: low|medium|high).
# Set to an empty string for non-reasoning models (e.g. llama-3.1-8b-instant).
GROQ_REASONING_EFFORT = os.getenv("GROQ_REASONING_EFFORT", "low").strip()

# Uploaded PDF storage. Relative values resolve against backend/.
STORAGE_DIR = Path(os.getenv("STORAGE_DIR", "storage"))
if not STORAGE_DIR.is_absolute():
    STORAGE_DIR = BACKEND_DIR / STORAGE_DIR
STORAGE_DIR = STORAGE_DIR.resolve()

# Embeddings run locally (fastembed / ONNX). The vector size comes from the
# model (see embeddings.EMBEDDING_DIM). Changing the model needs migrate_db.py
# followed by reingest.py --all.
EMBEDDING_MODEL = os.getenv("EMBEDDING_MODEL", "BAAI/bge-small-en-v1.5").strip()

# Chunking
CHUNK_SIZE = 1000
CHUNK_OVERLAP = 200
RETRIEVAL_K = 5

# LLM Parameters
LLM_TEMPERATURE = 0.7

# Hybrid Retrieval Config (env vars with defaults)
ENABLE_SPARSE = os.getenv("ENABLE_SPARSE", "true").lower() == "true"
RRF_K = int(os.getenv("RRF_K", "60"))
CANDIDATE_COUNT = int(os.getenv("CANDIDATE_COUNT", "20"))
# Chunks sent to the LLM per question.
FINAL_TOP_N = int(os.getenv("FINAL_TOP_N", "6"))

# Reranking runs locally (fastembed cross-encoder), never through the LLM.
#   local: rerank the RRF candidates with RERANKER_MODEL
#   none:  keep the RRF order
RERANKER = os.getenv("RERANKER", "local").strip().lower()
if RERANKER not in ("local", "none"):
    print(f"[!] RERANKER={RERANKER!r} is not 'local' or 'none'; using 'local'.")
    RERANKER = "local"
RERANKER_MODEL = os.getenv("RERANKER_MODEL", "Xenova/ms-marco-MiniLM-L-6-v2").strip()

# LLM budget (Groq free tier: 8,000 tokens/minute for gpt-oss-20b).
# Each source sent with a question is trimmed to this many characters around the match.
CHAT_SOURCE_CHARS = int(os.getenv("CHAT_SOURCE_CHARS", "1200"))
# max_tokens includes the model's (hidden) reasoning tokens.
ANSWER_MAX_TOKENS = int(os.getenv("ANSWER_MAX_TOKENS", "600"))
SUMMARY_INPUT_CHARS = int(os.getenv("SUMMARY_INPUT_CHARS", "6000"))
SUMMARY_MAX_WORDS = int(os.getenv("SUMMARY_MAX_WORDS", "180"))
SUMMARY_MAX_TOKENS = int(os.getenv("SUMMARY_MAX_TOKENS", "600"))
# A 429 is retried once in the same request only if Groq asks to wait this long or less.
LLM_RETRY_MAX_WAIT = float(os.getenv("LLM_RETRY_MAX_WAIT", "10"))

print("[OK] Environment configured successfully")
