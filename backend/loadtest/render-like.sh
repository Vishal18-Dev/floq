#!/usr/bin/env bash
# Boot a throwaway floq backend + Postgres in Docker with Render-like limits,
# for the load test. Nothing here touches production: the DB is a fresh
# container that is deleted by `render-like.sh down`.
#
#   backend/loadtest/render-like.sh up     # build first: npm run build (repo root)
#   backend/loadtest/render-like.sh down
#
# Limits approximate the beta plan in render.yaml:
#   web  "starter"      ~0.5 CPU, 512 MB
#   db   "basic-256mb"  ~0.1 CPU, 256 MB  (override with DB_CPUS / API_CPUS)
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
NET=floq-lt
API_CPUS="${API_CPUS:-0.5}"
DB_CPUS="${DB_CPUS:-0.1}"

case "${1:-up}" in
  up)
    docker network create "$NET" >/dev/null 2>&1 || true
    docker rm -f floq-lt-db floq-lt-api >/dev/null 2>&1 || true
    docker run -d --name floq-lt-db --network "$NET" --cpus="$DB_CPUS" --memory=256m \
      -e POSTGRES_USER=floq -e POSTGRES_PASSWORD=loadtest -e POSTGRES_DB=floq_lt \
      -p 55432:5432 postgres:16-alpine >/dev/null
    until docker exec floq-lt-db pg_isready -U floq -d floq_lt >/dev/null 2>&1; do sleep 1; done
    sleep 2
    docker run -d --name floq-lt-api --network "$NET" --cpus="$API_CPUS" --memory=512m \
      -v "$ROOT":/app:ro -w /app \
      -e NODE_ENV=development -e PORT=4000 \
      -e DATABASE_URL=postgresql://floq:loadtest@floq-lt-db:5432/floq_lt \
      -e ADMIN_KEY=floq-dev-admin-key-local-only \
      -p 4000:4000 node:22-alpine node backend/dist/server.js >/dev/null
    until curl -sf http://localhost:4000/api/health >/dev/null; do sleep 1; done
    echo "floq load-test backend up on http://localhost:4000 (api ${API_CPUS} CPU, db ${DB_CPUS} CPU)"
    echo "DB for checks: postgresql://floq:loadtest@localhost:55432/floq_lt"
    ;;
  down)
    docker rm -f floq-lt-db floq-lt-api >/dev/null 2>&1 || true
    ;;
esac
