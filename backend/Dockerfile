# Briefly API. Built for small hosts (Render free: 512 MB RAM, 0.1 CPU):
# one worker, one ONNX thread per model, both models baked into the image.
FROM python:3.11-slim

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PIP_NO_CACHE_DIR=1 \
    PIP_DISABLE_PIP_VERSION_CHECK=1 \
    # One thread for ONNX Runtime / OpenMP; fewer glibc malloc arenas (less RSS).
    OMP_NUM_THREADS=1 \
    MODEL_THREADS=1 \
    MALLOC_ARENA_MAX=2 \
    MODEL_CACHE_DIR=/app/.models \
    PORT=8000

WORKDIR /app

COPY requirements.txt .
RUN pip install -r requirements.txt

# Download both models at build time into /app/.models, so containers never fetch
# them on startup (and the first upload or question doesn't wait for a download).
ARG EMBEDDING_MODEL=BAAI/bge-small-en-v1.5
ARG RERANKER_MODEL=Xenova/ms-marco-MiniLM-L-6-v2
ENV EMBEDDING_MODEL=${EMBEDDING_MODEL} \
    RERANKER_MODEL=${RERANKER_MODEL}
RUN python -c "import os; \
from fastembed import TextEmbedding; \
from fastembed.rerank.cross_encoder import TextCrossEncoder; \
TextEmbedding(os.environ['EMBEDDING_MODEL'], cache_dir='/app/.models'); \
TextCrossEncoder(os.environ['RERANKER_MODEL'], cache_dir='/app/.models')" \
    && chmod -R a+rX /app/.models
# From here on, models load from the image only.
ENV HF_HUB_OFFLINE=1

# Production default: no cross-encoder. Measured under 512 MB / 0.1 CPU, the local
# reranker pushed a question to ~506 MB (cgroup peak) and took ~29 s to score 20
# passages. Set RERANKER=local to turn it back on where there is more headroom.
ENV RERANKER=none

# Unprivileged user. Application code is copied without .env, .models, storage or
# virtualenvs (see .dockerignore); configuration comes from environment variables.
RUN useradd --uid 10001 --no-create-home --shell /usr/sbin/nologin briefly \
    && mkdir -p /app/storage \
    && chown briefly /app/storage
COPY --chown=root:root . .
USER briefly

EXPOSE 8000

HEALTHCHECK --interval=30s --timeout=10s --start-period=90s --retries=3 \
    CMD python -c "import os, urllib.request; urllib.request.urlopen('http://127.0.0.1:%s/health' % os.environ.get('PORT', '8000'), timeout=8)"

# $PORT comes from the host (Render sets it). --proxy-headers: the client address is
# taken from X-Forwarded-For (Render's proxy appends it), so per-IP rate limits work.
CMD ["sh", "-c", "exec uvicorn main:app --host 0.0.0.0 --port ${PORT:-8000} --workers 1 --proxy-headers --forwarded-allow-ips='*' --timeout-keep-alive 5"]
