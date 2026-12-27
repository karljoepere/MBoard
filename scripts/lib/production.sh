# shellcheck shell=bash
# Shared by scripts/deploy.sh and scripts/rollback.sh (Milestone 12e, ADR-029). Sourced from the
# root of the server's clone; both scripts load it completely before they check out another tag.

readonly VERSION_FILE=.env.version
# What the last deploy replaced: MBOARD_PREVIOUS_VERSION and MBOARD_PREVIOUS_SNAPSHOT (git-ignored).
# shellcheck disable=SC2034 # used by the scripts that source this file
readonly ROLLBACK_FILE=.env.rollback
readonly IMAGE_PREFIX=ghcr.io/karljoepere/mboard-

# Compose prefers a variable of the shell over every --env-file; only the version files may decide.
unset MBOARD_VERSION

compose_with() {
  local version_file=$1
  shift
  docker compose --env-file .env.production --env-file "$version_file" -f compose.production.yaml "$@"
}
compose() { compose_with "$VERSION_FILE" "$@"; }

setting() { sed -n "s/^$2=//p" "$1" 2>/dev/null | tail -n 1; }
valid_tag() { [[ $1 =~ ^v[0-9]+\.[0-9]+\.[0-9]+$ ]]; }

write_version() { (umask 077; printf 'MBOARD_VERSION=%s\n' "$2" >"$1"); }

require_clean_clone() {
  [[ -f .env.production ]] || { echo ".env.production is missing (scripts/generate-production-env.sh)." >&2; exit 1; }
  if [[ -n $(git status --porcelain) ]]; then
    echo "The clone has local changes; $1 refuses to continue. Review them with git status." >&2
    exit 1
  fi
}

# Caddy and PostgreSQL's setup read their mounted files without the right to bypass permissions,
# so the files must be readable whatever umask made the clone (Git does not track this).
checkout_tag() {
  (umask 022; git -c advice.detachedHead=false checkout --quiet "refs/tags/$1") || return 1
  local path
  for path in infra/caddy infra/postgres; do
    if [[ -d $path ]]; then chmod -R a+rX "$path"; fi
  done
}

# Compose waits for health checks, but the worker and the backup service have none: "started once"
# is enough for it, also for a service that keeps crashing. So: running, and not restarted since.
require_steady() {
  local service before after failed=0
  local -A first=()
  for service in worker backup; do
    first[$service]=$(service_state "$service")
  done
  echo "Checking that the worker and the backup service keep running…"
  sleep "${MBOARD_STEADY_SECONDS:-20}"
  for service in worker backup; do
    before=${first[$service]}
    after=$(service_state "$service")
    if [[ $after != running* || $after != "$before" ]]; then
      echo "The $service service does not keep running. Its last log lines:" >&2
      compose logs --no-color --tail 15 "$service" >&2 || true
      failed=1
    fi
  done
  return "$failed"
}

service_state() {
  local id
  id=$(compose ps --all --quiet "$1") || return 0
  [[ -n $id ]] || return 0
  docker inspect --format '{{.State.Status}} {{.RestartCount}} {{.State.StartedAt}}' "$id" || true
}

# A changed Caddyfile is no change of the service for Compose, so Caddy is told to load it.
reload_caddy() {
  local config=/etc/caddy/Caddyfile
  compose exec -T caddy caddy validate --config "$config" >/dev/null &&
    compose exec -T caddy caddy reload --config "$config" >/dev/null
}

older_than() { [[ $1 != "$2" && $(printf '%s\n%s\n' "$1" "$2" | sort -V | head -n 1) == "$1" ]]; }

# Removes MBoard's own release images older than both given versions. Everything else stays: newer
# releases, other tags, other images.
remove_old_images() {
  local image name tag
  while read -r image; do
    name=${image%:*} tag=${image##*:}
    [[ $name == "${IMAGE_PREFIX}web" || $name == "${IMAGE_PREFIX}worker" || $name == "${IMAGE_PREFIX}tools" ]] || continue
    valid_tag "$tag" || continue
    if older_than "$tag" "$1" && older_than "$tag" "$2"; then
      if docker image rm "$image" >/dev/null; then echo "Removed the old image $image."; else
        echo "The old image $image could not be removed (docker image ls)." >&2
      fi
    fi
  done < <(docker image ls --format '{{.Repository}}:{{.Tag}}')
}

show_versions() { compose ps --format 'table {{.Service}}\t{{.Image}}\t{{.Status}}'; }
