#!/usr/bin/env bash
# Deploys one released version on the production server (Milestone 12a; docs/DEPLOYMENT.md).
#
#   scripts/deploy.sh v0.12.0
#
# Verify the tag → check it out (detached) → pull the new images → back up with the live version
# → switch .env.version → migrate → start → wait for health → print the versions. Refuses a dirty
# clone or a missing .env.production. The server never builds: it pulls the images CI built for
# the tag. A failed pull changes nothing (the live version and .env.version stay as they were), so
# the script can simply be run again.
# Rollback: scripts/deploy.sh <previous tag> — only when no migration ran in between; otherwise
# restore the pre-deploy backup (runbook, "Roll back").
set -Eeuo pipefail

tag=${1:-}
[[ $tag =~ ^v[0-9]+\.[0-9]+\.[0-9]+$ ]] || { echo "Usage: scripts/deploy.sh vMAJOR.MINOR.PATCH" >&2; exit 1; }

cd "$(dirname "$0")/.."
[[ -f .env.production ]] || { echo ".env.production is missing (scripts/generate-production-env.sh)." >&2; exit 1; }
if [[ -n $(git status --porcelain) ]]; then
  echo "The clone has local changes; deploy refuses to continue. Review them with git status." >&2
  exit 1
fi

echo "Fetching tags…"
git fetch --quiet --tags origin
git rev-parse --verify --quiet "refs/tags/$tag" >/dev/null || { echo "Tag $tag does not exist." >&2; exit 1; }
git -c advice.detachedHead=false checkout --quiet "refs/tags/$tag"
# Re-run the checked-out version of this script if it differs from the running one.
if [[ ${MBOARD_DEPLOY_REEXEC:-} != "$tag" ]]; then
  export MBOARD_DEPLOY_REEXEC=$tag
  exec "$0" "$tag"
fi

previous=$(sed -n 's/^MBOARD_VERSION=//p' .env.version 2>/dev/null || true)
compose_with() {
  local version_file=$1
  shift
  docker compose --env-file .env.production --env-file "$version_file" -f compose.production.yaml "$@"
}
compose() { compose_with .env.version "$@"; }

# Pull first, with the new version in a separate file: if the pull fails (network, registry, a
# tag CI has not finished), nothing has changed and the live version keeps running.
umask 077
next=.env.version.next
trap 'rm -f "$next"' EXIT
printf 'MBOARD_VERSION=%s\n' "$tag" >"$next"
echo "Pulling $tag…"
if ! compose_with "$next" pull --quiet; then
  echo "Pulling the $tag images failed; nothing was changed (live: ${previous:-none}). Run the deploy again." >&2
  exit 1
fi

# The backup runs with the version that is live now (its tools image is already on the server).
if [[ -n $previous ]]; then
  echo "Backing up with $previous before the deploy…"
  compose up -d --wait postgres
  compose run --rm tools backup
else
  echo "First deploy: no earlier version, no backup yet."
fi

mv "$next" .env.version
compose up -d --wait postgres
echo "Applying migrations…"
compose run --rm migrate
echo "Starting $tag…"
compose up -d --wait --remove-orphans
compose ps --format 'table {{.Service}}\t{{.Image}}\t{{.Status}}'
echo "Deployed $tag (previously ${previous:-none})."
