#!/usr/bin/env bash
# `docker compose` for the production stack with its settings and the deployed version.
#   scripts/mboard-compose.sh ps
#   scripts/mboard-compose.sh logs --tail 200 web
#   scripts/mboard-compose.sh run --rm tools restore-drill
set -Eeuo pipefail
cd "$(dirname "$0")/.."
[[ -f .env.production ]] || { echo ".env.production is missing (scripts/generate-production-env.sh)." >&2; exit 1; }
[[ -f .env.version ]] || { echo ".env.version is missing: deploy a version first (scripts/deploy.sh <tag>)." >&2; exit 1; }
exec docker compose --env-file .env.production --env-file .env.version -f compose.production.yaml "$@"
