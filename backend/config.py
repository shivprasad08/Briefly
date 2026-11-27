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

# Embeddings (Mistral). mistral-embed returns 1024-dimensional vectors.
EMBEDDING_MODEL = "mistral-embed"
EMBEDDING_DIM = 1024
EMBEDDING_BATCH_SIZE = 32
# Free plan allows ~1 request/second; space requests and retry 429s.
MISTRAL_MIN_INTERVAL_SECONDS = float(os.getenv("MISTRAL_MIN_INTERVAL_SECONDS", "1.1"))
MISTRAL_MAX_ATTEMPTS = 5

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
FINAL_TOP_N = int(os.getenv("FINAL_TOP_N", "5"))

# External services
MISTRAL_API_KEY = os.getenv("MISTRAL_API_KEY")

print("[OK] Environment configured successfully")
