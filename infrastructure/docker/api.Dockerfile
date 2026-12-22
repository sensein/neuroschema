# API + MCP server (FastAPI). Also runs the ingest job, which needs Node to read scripts/rubric.mjs and
# compute run history with scripts/site.mjs, exactly as the static build does.
FROM python:3.13-slim AS api
RUN apt-get update && apt-get install -y --no-install-recommends nodejs ca-certificates && rm -rf /var/lib/apt/lists/*
COPY --from=ghcr.io/astral-sh/uv:0.9.15 /uv /bin/uv
WORKDIR /app/backend
COPY backend/pyproject.toml backend/uv.lock ./
RUN uv sync --frozen --no-dev --no-install-project
COPY backend/ ./
COPY scripts/ /app/scripts/
COPY site.config.json /app/
ENV CATALOG_REPO=/app PATH=/app/backend/.venv/bin:$PATH PYTHONUNBUFFERED=1
# data/ is mounted read-only at /app/data (the repository's data folder, updated by evaluation runs).
EXPOSE 8000
USER nobody
CMD ["uvicorn", "catalog_api.app:app", "--host", "0.0.0.0", "--port", "8000", "--proxy-headers", "--forwarded-allow-ips", "*"]

# Production sync (infrastructure/production/sync.sh): the same image plus git, to fast-forward the server's
# checkout and run the ingest when data/ changes. Build it with `target: sync`; the default target stays `api`.
FROM api AS sync
USER root
RUN apt-get update && apt-get install -y --no-install-recommends git && rm -rf /var/lib/apt/lists/*
# It runs as the checkout's owner (any uid, often not in /etc/passwd); the ingest records USER as its operator.
ENV HOME=/tmp USER=sync LOGNAME=sync GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=safe.directory GIT_CONFIG_VALUE_0=*
CMD ["sh", "/usr/local/bin/sync.sh", "loop"]

FROM api
