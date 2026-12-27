#!/usr/bin/env bash
# Goes back to the previous version together with the backup its deploy took (Milestone 12e,
# ADR-029; docs/DEPLOYMENT.md, "Roll back"). scripts/deploy.sh prints the exact command:
#
#   scripts/rollback.sh v0.15.0 1a2b3c4d
#
# Needed when a migration ran in between: the old version doesn't know the new schema. Everything
# (restore, migrations, start) runs with the previous version's images and files, so no newer
# migration is applied again. Everything entered after that backup is lost.
set -Eeuo pipefail

cd "$(dirname "$0")/.."
# shellcheck source=scripts/lib/production.sh
source scripts/lib/production.sh

phase=before live="" original="" next=.env.version.next

# shellcheck disable=SC2329 # called by the EXIT trap
on_exit() {
  local code=$?
  rm -f "$next"
  ((code != 0)) || return 0
  case $phase in
    before) echo "The rollback stopped; nothing was changed (live: $live)." >&2 ;;
    stopped)
      # Back to the files of the version in .env.version, which also hold this script.
      (umask 022; git -c advice.detachedHead=false checkout --quiet "$original") || true
      echo "The rollback did not finish. The web, the worker and the backup service are STOPPED." >&2
      echo "Read the message above. Then run the same command again, or, only if it says that nothing" >&2
      echo "was changed, start $live again: scripts/mboard-compose.sh up -d --wait" >&2
      ;;
    restored)
      echo "The backup was restored and .env.version names $tag, but $tag did not start properly." >&2
      echo "See scripts/mboard-compose.sh ps and logs --tail 100, then scripts/mboard-compose.sh up -d --wait" >&2
      ;;
  esac
}

main() {
  tag=${1:-}
  local id=${2:-}
  if ! valid_tag "$tag" || [[ ! $id =~ ^[0-9a-f]{8,64}$ ]] || (($# != 2)); then
    echo "Usage: scripts/rollback.sh <previous tag> <snapshot id>   (scripts/deploy.sh printed both)" >&2
    exit 1
  fi
  require_clean_clone rollback
  live=$(setting "$VERSION_FILE" MBOARD_VERSION)
  [[ -n $live ]] || { echo ".env.version is missing: nothing is deployed." >&2; exit 1; }
  git rev-parse --verify --quiet "refs/tags/$tag" >/dev/null || { echo "Tag $tag does not exist." >&2; exit 1; }
  original=$(git rev-parse HEAD)
  trap on_exit EXIT

  write_version "$next" "$tag"
  echo "Pulling $tag…"
  compose_with "$next" pull --quiet

  echo "Stopping $live…"
  phase=stopped
  # The backup service too: a backup must not run into the restore.
  compose stop web worker backup
  checkout_tag "$tag"
  compose_with "$next" up -d --wait postgres
  # Compose asks for a terminal by itself; without one (a test) the confirmation comes from stdin.
  local terminal=()
  [[ -t 0 ]] || terminal=(-T)
  compose_with "$next" run --rm "${terminal[@]}" tools disaster-restore --snapshot "$id"
  # Versions before v0.16.0 don't sign anyone out after a restore; for later ones this finds nothing.
  compose_with "$next" exec -T postgres psql -Xq -v ON_ERROR_STOP=1 -U mboard_migrator -d mboard \
    -c "delete from sessions" -c "delete from verifications"

  mv "$next" "$VERSION_FILE"
  rm -f "$ROLLBACK_FILE"
  phase=restored
  echo "Starting $tag…"
  compose up -d --wait --remove-orphans
  reload_caddy
  require_steady
  phase=finished
  show_versions
  echo "Rolled back from $live to $tag with snapshot $id. Everyone was signed out."
  echo "Check what the restore brought back: passwords, guest links and access changed since that backup"
  echo "(docs/DEPLOYMENT.md, \"After a restore\")."
}

main "$@"; exit
