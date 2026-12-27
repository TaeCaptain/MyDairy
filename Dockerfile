FROM python:3.12-slim

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PIP_NO_CACHE_DIR=1 \
    PORT=8000

WORKDIR /app

# Create a dedicated non-root user and group
RUN addgroup --system appgroup \
    && adduser --system --ingroup appgroup --no-create-home appuser

# Copy package metadata and application source
COPY pyproject.toml README.md ./
COPY app ./app
COPY frontend ./frontend

# Install MyGym Diary with PostgreSQL (psycopg v3) driver
RUN pip install --no-cache-dir ".[postgres]" \
    && chown -R appuser:appgroup /app

USER appuser

EXPOSE 8000

HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
    CMD python -c "import os, urllib.request; port = os.environ.get('PORT', '8000'); resp = urllib.request.urlopen(f'http://127.0.0.1:{port}/api/v1/health', timeout=4); assert resp.status == 200"

CMD ["sh", "-c", "exec uvicorn app.main:app --host 0.0.0.0 --port ${PORT:-8000} --proxy-headers --forwarded-allow-ips='*'"]
