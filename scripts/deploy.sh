#!/usr/bin/env bash
# Deploys one released version on the production server (Milestone 12a; docs/DEPLOYMENT.md).
#
#   scripts/deploy.sh v0.16.0
#
# Verify the tag → check it out (detached) → pull the new images → back up with the live version
# → switch .env.version → migrate → start → wait for health → reload Caddy → check that the worker
# and the backup service keep running → remove images older than the previous version. Refuses a
# dirty clone or a missing .env.production. The server never builds: it pulls the images CI built.
#
# If the pull or the backup fails, nothing has changed: the live version, .env.version and the
# clone are as before, so the script can simply be run again. After the backup it always prints the
# snapshot and the rollback command: scripts/rollback.sh <previous tag> <snapshot id>.
set -Eeuo pipefail

cd "$(dirname "$0")/.."
# shellcheck source=scripts/lib/production.sh
source scripts/lib/production.sh

phase=before previous="" snapshot="" next=.env.version.next backup_log=""

print_rollback() {
  if [[ -n $snapshot && -n $previous ]]; then
    echo "Backup before this deploy: snapshot $snapshot (kept for at least 14 days)."
    echo "Previous version: $previous. To go back to it with that backup (later entries are lost):"
    echo "  scripts/rollback.sh $previous $snapshot"
  elif [[ -n $previous ]]; then
    echo "Previous version: $previous. There is no backup of it to roll back to."
  fi
}

# shellcheck disable=SC2329 # called by the EXIT trap
on_exit() {
  local code=$?
  rm -f "$next" "$backup_log"
  ((code != 0)) || return 0
  case $phase in
    before)
      # The clone must match what runs: the next `up -d` or reboot reads its files.
      if [[ -n $previous ]] && checkout_tag "$previous"; then
        echo "The deploy stopped before the switch; nothing was changed (live: $previous). Run the deploy again." >&2
      else
        echo "The deploy stopped before the switch; nothing was changed (live: ${previous:-none})." >&2
      fi
      ;;
    switched)
      echo "The deploy of $tag FAILED after the switch; the new version may run only partly." >&2
      echo "Read the message above, and scripts/mboard-compose.sh logs --tail 100." >&2
      print_rollback >&2
      ;;
  esac
}

main() {
  tag=${1:-}
  valid_tag "$tag" || { echo "Usage: scripts/deploy.sh vMAJOR.MINOR.PATCH" >&2; exit 1; }
  require_clean_clone deploy
  local name value
  for name in MBOARD_HSTS MBOARD_WWW_REDIRECT; do
    value=$(setting .env.production "$name" | tr -d "\"'\r")
    [[ -z $value || $value == on || $value == off ]] ||
      { echo "$name in .env.production must be on or off. Nothing was changed." >&2; exit 1; }
  done

  # Re-run the checked-out version of this script if it differs from the running one.
  if [[ ${MBOARD_DEPLOY_REEXEC:-} != "$tag" ]]; then
    echo "Fetching tags…"
    git fetch --quiet --tags origin
    git rev-parse --verify --quiet "refs/tags/$tag" >/dev/null || { echo "Tag $tag does not exist." >&2; exit 1; }
    checkout_tag "$tag"
    export MBOARD_DEPLOY_REEXEC=$tag
    exec "$0" "$tag"
  fi

  previous=$(setting "$VERSION_FILE" MBOARD_VERSION)
  trap on_exit EXIT

  # Pull first, with the new version in a separate file: if the pull fails (network, registry, a
  # tag CI has not finished), nothing has changed and the live version keeps running.
  write_version "$next" "$tag"
  echo "Pulling $tag…"
  compose_with "$next" pull --quiet || { echo "Pulling the $tag images failed." >&2; exit 1; }

  if [[ -n $previous ]]; then
    back_up_live_version
  else
    echo "First deploy: no earlier version, no backup yet."
  fi

  mv "$next" "$VERSION_FILE"
  phase=switched
  # Deploying the live version again (a retry after a failure) must not forget what it replaced.
  if [[ $previous == "$tag" ]]; then
    previous=$(setting "$ROLLBACK_FILE" MBOARD_PREVIOUS_VERSION)
    snapshot=$(setting "$ROLLBACK_FILE" MBOARD_PREVIOUS_SNAPSHOT)
  elif [[ -n $previous ]]; then
    (umask 077; printf 'MBOARD_PREVIOUS_VERSION=%s\nMBOARD_PREVIOUS_SNAPSHOT=%s\n' "$previous" "$snapshot" >"$ROLLBACK_FILE")
  fi
  compose up -d --wait postgres
  echo "Applying migrations…"
  compose run --rm migrate
  echo "Starting $tag…"
  compose up -d --wait --remove-orphans
  reload_caddy || { echo "Caddy refused its configuration (infra/caddy, MBOARD_HSTS, MBOARD_WWW_REDIRECT)." >&2; exit 1; }
  require_steady || exit 1
  phase=finished
  if [[ -n $previous ]]; then remove_old_images "$tag" "$previous"; fi
  show_versions
  echo "Deployed $tag (previously ${previous:-none})."
  print_rollback
}

# With the live version's images and its own files (its compose file still describes what runs).
back_up_live_version() {
  local status=0
  echo "Backing up with $previous before the deploy…"
  if git rev-parse --verify --quiet "refs/tags/$previous" >/dev/null; then checkout_tag "$previous"; fi
  backup_log=$(mktemp)
  compose up -d --wait postgres
  # Versions before v0.16.0 ignore --deploy and make an ordinary daily backup.
  compose run --rm -T tools backup --deploy | tee "$backup_log" || status=$?
  if ((status == 4)); then
    echo "No account exists yet, so there is nothing to back up."
  elif ((status != 0)); then
    echo "The backup failed." >&2
    exit 1
  else
    snapshot=$(sed -n 's/.*Backup finished: snapshot \([0-9a-f]\{8,64\}\),.*/\1/p' "$backup_log" | tail -n 1)
    [[ -n $snapshot ]] || { echo "The backup did not report its snapshot." >&2; exit 1; }
  fi
  checkout_tag "$tag"
}

main "$@"; exit
