#!/usr/bin/env bash
# MBoard operations (Milestone 12a, ADR-026): the entry point of the tools image.
#
#   mboard-ops migrate                     apply the committed migrations to the production database
#   mboard-ops init-repository             create the restic repository once (B2 bucket)
#   mboard-ops backup [--deploy]           one backup now (dump + files into one restic snapshot);
#                                          exit 4 when the database has no account to back up
#   mboard-ops backup-loop                 the daily scheduler of the `backup` service
#   mboard-ops check                       restic check with a small read-data subset
#   mboard-ops snapshots                   list the snapshots (read-only)
#   mboard-ops snapshot-info [--snapshot ID]
#                                          one snapshot's time, size, accounts and version
#   mboard-ops offsite-copy [--first]      owner's PC: copy the repository into a local one, reading
#                                          the source with a read-only key; --first starts a new copy
#   mboard-ops storage-verify              compare the file rows with the storage volume
#   mboard-ops counts                      rows per table and the latest migration
#   mboard-ops telemetry-report            BMW values stored per day (last 30 days) and the size of
#                                          their table; reads only
#   mboard-ops restore-drill [--tag daily|transfer] [--snapshot ID] [--cleanup]
#                                          restore into a NEW database and directory, compare, report
#   mboard-ops drill-cleanup <database>    drop a drill database (mboard_drill_* only)
#   mboard-ops transfer-export             owner's PC: dump mboard_dev + .mboard-storage, tag `transfer`
#   mboard-ops initial-transfer [--snapshot ID]
#                                          server: restore the transfer into the EMPTY production DB
#   mboard-ops disaster-restore [--snapshot ID] [--current-database-unreadable]
#                                          server: replace production with a daily snapshot (typed
#                                          confirmation; web and worker must be stopped). The option
#                                          goes on although the current database can't be dumped
#   mboard-ops reset-two-factor <email>    lost phone and backup codes: turn the account's
#                                          two-factor sign-in off and sign it out everywhere
#   mboard-ops withdraw-access <email>     the person may no longer sign in: signed out everywhere,
#                                          guest links revoked, BMW signed out; their data stays
#   mboard-ops restore-access <email>      the person can sign in again
#
# Output never contains secrets or owner content: counts, checksums, migration tags, snapshot IDs
# and random storage keys only. Passwords reach PostgreSQL and restic through the environment.
set -Eeuo pipefail
umask 077

readonly OPS_DIR=/opt/mboard-ops
readonly WORK_DIR=${MBOARD_WORK_DIR:-/var/lib/mboard/work}
readonly STORAGE_DIR=${MBOARD_STORAGE_DIR:-/var/lib/mboard/storage}
readonly STAGING_DIR="$WORK_DIR/backup"
readonly DB_HOST=${MBOARD_DB_HOST:-postgres}
readonly DB_PORT=${MBOARD_DB_PORT:-5432}
readonly DB_NAME=${MBOARD_DB_NAME:-mboard}
readonly RUNTIME_ROLE=mboard_app
readonly WORKER_ROLE=mboard_worker
readonly RESTIC_HOST=mboard
# The offsite copy's repository inside the container (infra/drill/compose.yaml mounts it).
readonly OFFSITE_DIR=${MBOARD_OFFSITE_REPOSITORY:-/var/lib/mboard/offsite}
# Below this share of free disk the daily backup reports `disk_low`; Administration uses the same
# value (DISK_LOW_BELOW_PERCENT in apps/web/lib/settings-presentation.ts).
readonly MIN_FREE_PERCENT=${MBOARD_MIN_FREE_PERCENT:-15}
# Kept free on top of what a restore needs.
readonly SPACE_MARGIN_BYTES=209715200
export RESTIC_CACHE_DIR=${RESTIC_CACHE_DIR:-$WORK_DIR/restic-cache}

log() { printf '%s %s\n' "$(date '+%Y-%m-%d %H:%M:%S %Z')" "$*"; }
fail() { log "ERROR: $*" >&2; exit 1; }

require() {
  local name
  for name in "$@"; do
    [[ -n "${!name:-}" ]] || fail "$name is not set."
  done
}

# The migration owner (superuser in the PostgreSQL container) on one database.
migrator_url() {
  require MBOARD_DB_MIGRATOR_USER MBOARD_DB_MIGRATOR_PASSWORD
  printf 'postgres://%s:%s@%s:%s/%s' "$MBOARD_DB_MIGRATOR_USER" "$MBOARD_DB_MIGRATOR_PASSWORD" \
    "$DB_HOST" "$DB_PORT" "$1"
}

pg_env() {
  require MBOARD_DB_MIGRATOR_USER MBOARD_DB_MIGRATOR_PASSWORD
  export PGHOST=$DB_HOST PGPORT=$DB_PORT PGUSER=$MBOARD_DB_MIGRATOR_USER
  export PGPASSWORD=$MBOARD_DB_MIGRATOR_PASSWORD PGDATABASE=postgres
}

ops() { (cd /app/apps/worker && node --import tsx src/ops/cli.ts "$@"); }
ops_on() { local database=$1; shift; MBOARD_OPS_DATABASE_URL=$(migrator_url "$database") ops "$@"; }

# Backups, checks and restores exclude each other for their whole run (file descriptor 9).
take_lock() {
  exec 9>"$WORK_DIR/backup.lock"
  flock --nonblock 9 || fail "Another backup, check or restore is running; try again when it has finished."
}

# Free bytes for this user on the disk that holds $1.
free_bytes() { df --output=avail --block-size=1 "$1" | tail -n 1 | tr -d ' '; }

require_space() {
  local needed=$(($1 + SPACE_MARGIN_BYTES)) purpose=$2 free
  free=$(free_bytes "$WORK_DIR")
  ((free >= needed)) ||
    fail "Not enough free disk space $purpose: $((needed / 1000000)) MB needed, $((free / 1000000)) MB free. Nothing was changed."
}

directory_bytes() { du --summarize --block-size=1 "$1" | cut -f 1; }

# Removes locks a killed restic left behind. restic calls a lock stale when its process is gone
# (same container) or after 30 minutes; a running restic's lock is never removed.
unlock_stale() { restic unlock >/dev/null 2>&1 || log "WARNING: old restic locks could not be checked."; }

# restic exits with 11 when the repository is locked.
restic_failure_code() { if (($1 == 11)); then echo repository_locked; else echo "$2"; fi; }

valid_database_name() { [[ $1 =~ ^[a-z][a-z0-9_]{0,62}$ ]]; }

database_exists() {
  [[ $(psql -XAtq -v ON_ERROR_STOP=1 -v name="$1" <<'SQL'
select count(*) from pg_database where datname = :'name';
SQL
) == 1 ]]
}

# Fails while the web or the worker holds a connection to the database.
require_application_stopped() {
  local connected
  connected=$(psql -XAtq -v ON_ERROR_STOP=1 -v name="$1" -v runtime="$RUNTIME_ROLE" -v worker="$WORKER_ROLE" <<'SQL'
select count(*) from pg_stat_activity where datname = :'name' and usename in (:'runtime', :'worker');
SQL
)
  [[ $connected == 0 ]] || fail "The web or the worker is still connected. Stop them first: scripts/mboard-compose.sh stop web worker"
}

create_database() {
  local name=$1 grant_application=$2
  valid_database_name "$name" || fail "Invalid database name."
  createdb --owner="$MBOARD_DB_MIGRATOR_USER" "$name"
  psql -Xq -v ON_ERROR_STOP=1 -v name="$name" -v runtime="$RUNTIME_ROLE" -v worker="$WORKER_ROLE" \
    -v grant="$grant_application" --dbname="$name" <<'SQL'
revoke connect on database :"name" from public;
select (:'grant' = 'yes' and exists (select 1 from pg_roles where rolname = :'runtime')) as grant_runtime,
       (:'grant' = 'yes' and exists (select 1 from pg_roles where rolname = :'worker')) as grant_worker
\gset
\if :grant_runtime
grant connect on database :"name" to :"runtime";
\endif
\if :grant_worker
grant connect on database :"name" to :"worker";
\endif
SQL
}

# Restores a custom-format dump. GRANT/REVOKE lines for roles this cluster does not have (the
# development cluster's test roles) are left out; everything else must apply without error.
restore_dump() {
  local dump=$1 database=$2 roles sql skipped
  roles=$(psql -XAtq -v ON_ERROR_STOP=1 -c "select rolname from pg_roles")
  sql="$WORK_DIR/restore.sql"
  pg_restore --no-owner --file="$sql" "$dump"
  skipped=$(awk -v roles="$roles" -v out="$sql.filtered" '
    BEGIN { n = split(roles, list, "\n"); for (i = 1; i <= n; i++) known[list[i]] = 1; skipped = 0 }
    /^(GRANT|REVOKE) .* (TO|FROM) [a-z_][a-z0-9_]*;$/ {
      role = $NF; sub(/;$/, "", role)
      if (role != "PUBLIC" && !(role in known)) { skipped++; next }
    }
    { print > out }
    END { print skipped }
  ' "$sql")
  psql -Xq -v ON_ERROR_STOP=1 --single-transaction --dbname="$database" --file="$sql.filtered" >/dev/null
  rm -f "$sql" "$sql.filtered"
  log "Database restored (${skipped} grant(s) to roles absent here were left out)."
}

restic_snapshot_id() {
  local tag=$1 snapshot=$2 id
  if [[ -n $snapshot ]]; then
    [[ $snapshot =~ ^[0-9a-f]{8,64}$ ]] || fail "Invalid snapshot ID."
    id=$snapshot
  else
    id=$(restic snapshots --no-lock --host "$RESTIC_HOST" --tag "$tag" --latest 1 --json |
      node -e 'let s="";process.stdin.on("data",(d)=>s+=d).on("end",()=>{const a=JSON.parse(s);process.stdout.write(a.length?a[a.length-1].short_id:"")})')
  fi
  [[ -n $id ]] || fail "No snapshot with tag $tag was found."
  printf '%s' "$id"
}

# The snapshot's size once restored.
snapshot_bytes() {
  local json
  json=$(restic stats --no-lock --mode restore-size --json "$1") || fail "restic could not read snapshot $1."
  sed -n 's/.*"total_size":\([0-9]*\).*/\1/p' <<<"$json"
}

# Prints what a snapshot holds without restoring it. Returns 5 when it has no account and 6 when
# it was made by a newer version than this one.
describe_snapshot() {
  local id=$1 bytes=$2 directory status=0
  directory=$(mktemp -d)
  if ! restic snapshots --no-lock --json "$id" >"$directory/snapshots.json" ||
    ! restic dump --no-lock "$id" "$STAGING_DIR/report.json" >"$directory/report.json"; then
    rm -rf "$directory"
    fail "Snapshot $id does not contain an MBoard database dump."
  fi
  ops snapshot-summary "$directory/snapshots.json" "$directory/report.json" "$bytes" || status=$?
  rm -rf "$directory"
  return "$status"
}

# Restores one snapshot under $1 and checks that it holds a dump and its report.
restic_restore() {
  local id=$1 target=$2 bytes
  rm -rf "$target"
  mkdir -p "$target"
  bytes=$(snapshot_bytes "$id")
  require_space "$bytes" "to unpack the snapshot"
  restic restore --no-lock "$id" --target "$target" >/dev/null || fail "restic could not restore snapshot $id."
  [[ -f "$target$STAGING_DIR/database.dump" && -f "$target$STAGING_DIR/report.json" ]] ||
    fail "Snapshot $id does not contain an MBoard database dump."
  log "Snapshot $id restored to a temporary directory."
}

copy_storage() {
  local from=$1 to=$2
  if [[ -d $from ]]; then
    cp -a "$from/." "$to/"
  fi
}

storage_is_empty() {
  [[ -z $(find "$STORAGE_DIR" -mindepth 1 -type f -print -quit) ]]
}

ping_healthchecks() {
  local suffix=$1
  [[ -n ${HEALTHCHECKS_BACKUP_URL:-} ]] || return 0
  curl -fsS -m 10 --retry 3 -o /dev/null "${HEALTHCHECKS_BACKUP_URL}${suffix}" ||
    log "WARNING: the Healthchecks ping failed."
}

record_backup() {
  ops_on "$DB_NAME" record-backup "$@" || log "WARNING: the backup status could not be recorded."
}

# ------------------------------------------------------------------------------------------------

cmd_migrate() {
  require MBOARD_DB_MIGRATOR_USER MBOARD_DB_MIGRATOR_PASSWORD MBOARD_DB_RUNTIME_PASSWORD
  (cd /app/apps/worker && APP_ENV=production \
    DATABASE_URL="postgres://$RUNTIME_ROLE:$MBOARD_DB_RUNTIME_PASSWORD@$DB_HOST:$DB_PORT/$DB_NAME" \
    DATABASE_MIGRATION_URL=$(migrator_url "$DB_NAME") \
    node --import tsx ../../packages/db/src/cli/migrate.ts)
}

cmd_init_repository() {
  require RESTIC_REPOSITORY RESTIC_PASSWORD
  if restic cat config >/dev/null 2>&1; then
    log "The restic repository already exists; nothing changed."
  else
    restic init >/dev/null
    log "Created the restic repository."
  fi
}

backup_failed() {
  log "Backup failed ($1)."
  record_backup failed "$1"
  ping_healthchecks /fail
  exit "${2:-1}"
}

# Every snapshot of the last 14 days stays, however many there are on one day: the backup a deploy
# took can't be pushed out by a later one (ADR-029).
forget_old_snapshots() {
  restic forget --host "$RESTIC_HOST" --tag daily --keep-within 14d --keep-daily 7 \
    --keep-weekly 4 --keep-monthly 3 --prune --quiet >/dev/null
}

disk_is_low() {
  local free size
  read -r free size < <(df --output=avail,size --block-size=1 "$STORAGE_DIR" | tail -n 1)
  ((free * 100 < size * MIN_FREE_PERCENT))
}

cmd_backup() {
  local tags=(--tag daily) deploy=no
  case ${1:-} in
    "") ;;
    --deploy) deploy=yes tags=(--tag "daily,deploy") ;;
    *) fail "Unknown option $1." ;;
  esac
  require RESTIC_REPOSITORY RESTIC_PASSWORD
  pg_env
  # The scheduled backup and one started by hand (e.g. by the deploy) share the staging directory.
  take_lock
  # The dump is not encrypted: it never outlives this run, also when a step fails.
  trap 'rm -rf "$STAGING_DIR"' EXIT
  rm -rf "$STAGING_DIR"
  mkdir -p "$STAGING_DIR"
  log "Backup started."
  # The dump comes first and the files right after it: a file uploaded in between is an orphan in
  # a restore, a file deleted in between is missing; storage-verify reports both (accepted window).
  ops_on "$DB_NAME" dump "$STAGING_DIR/database.dump" "$STAGING_DIR/report.json" ||
    backup_failed dump_failed
  local accounts output summary bytes snapshot status=0
  accounts=$(ops report-accounts "$STAGING_DIR/report.json") || backup_failed dump_failed
  # A new server before its restore: such a snapshot would become the newest one and hide the real
  # data from the next restore.
  if [[ $accounts == 0 ]]; then
    log "The database has no account yet, so there is nothing to back up."
    backup_failed empty_database 4
  fi
  unlock_stale
  output=$(restic backup --host "$RESTIC_HOST" "${tags[@]}" --json --quiet \
    "$STAGING_DIR" "$STORAGE_DIR") || status=$?
  ((status == 0)) || backup_failed "$(restic_failure_code "$status" upload_failed)"
  summary=$(grep '"message_type":"summary"' <<<"$output") || backup_failed upload_failed
  bytes=$(sed -n 's/.*"total_bytes_processed":\([0-9]*\).*/\1/p' <<<"$summary")
  snapshot=$(sed -n 's/.*"snapshot_id":"\([0-9a-f]\{8\}\).*/\1/p' <<<"$summary")
  rm -rf "$STAGING_DIR"
  forget_old_snapshots || status=$?
  ((status == 0)) || {
    log "Snapshot ${snapshot:-?} was saved, but old snapshots could not be removed."
    backup_failed "$(restic_failure_code "$status" retention_failed)"
  }
  record_backup ok "${bytes:-0}"
  # Not before a deploy: it has just pulled images and removes the old ones at its end.
  if [[ $deploy == no ]] && disk_is_low; then
    log "WARNING: less than $MIN_FREE_PERCENT % of the disk is free (disk_low). The backup itself was saved."
    record_backup failed disk_low
    ping_healthchecks /fail
  else
    ping_healthchecks ""
  fi
  log "Backup finished: snapshot ${snapshot:-?}, ${bytes:-0} bytes processed."
}

cmd_check() {
  require RESTIC_REPOSITORY RESTIC_PASSWORD
  take_lock
  unlock_stale
  local status=0 code
  restic check --read-data-subset="${MBOARD_CHECK_SUBSET:-5%}" >/dev/null || status=$?
  ((status == 0)) || {
    code=$(restic_failure_code "$status" check_failed)
    log "restic check failed ($code)."
    record_backup failed "$code"
    ping_healthchecks /fail
    exit 1
  }
  log "restic check passed (read-data subset ${MBOARD_CHECK_SUBSET:-5%})."
}

now_epoch() { date +%s; }

# A time of day on a date as epoch seconds. When the clocks go forward an hour is missing and
# `date` refuses a time in it; the same minute of the next hour that exists is used instead.
time_on_day() {
  local day=$1 hour=$((10#${2%:*})) minute=${2#*:} epoch
  while ((hour < 24)); do
    if epoch=$(date -d "$day $(printf '%02d' "$hour"):$minute" +%s 2>/dev/null); then
      printf '%s' "$epoch"
      return 0
    fi
    hour=$((hour + 1))
  done
  return 1
}

# The first backup time after $1 (epoch seconds) for the daily time $2 (HH:MM).
next_backup_after() {
  local now=$1 at=$2 day next
  day=$(date -d "@$now" +%F)
  next=$(time_on_day "$day" "$at")
  ((next > now)) || next=$(time_on_day "$(date -d "$day + 1 day" +%F)" "$at")
  printf '%s' "$next"
}

# A process of its own, so a failed step ends the backup and never the scheduler.
run_scheduled() { "$OPS_DIR/mboard-ops.sh" "$1" || true; }

# Daily at MBOARD_BACKUP_TIME (local time of TZ, default 02:10 Europe/Tallinn, an hour that exists
# once on every day); the restic check runs after the backup on MBOARD_CHECK_WEEKDAY
# (1 = Monday … 7 = Sunday, default 7).
cmd_backup_loop() {
  local at=${MBOARD_BACKUP_TIME:-02:10} weekday=${MBOARD_CHECK_WEEKDAY:-7}
  [[ $at =~ ^([01][0-9]|2[0-3]):[0-5][0-9]$ ]] || fail "MBOARD_BACKUP_TIME must be HH:MM."
  trap 'log "Backup scheduler stopped."; exit 0' TERM INT
  log "Backup scheduler started: daily at $at ($TZ), restic check on weekday $weekday."
  while true; do
    local now next
    now=$(now_epoch)
    next=$(next_backup_after "$now" "$at")
    log "Next backup: $(date -d "@$next" '+%Y-%m-%d %H:%M %Z')."
    sleep $((next - now)) &
    wait $! || true
    run_scheduled backup
    if [[ $(date -d "@$next" +%u) == "$weekday" ]]; then run_scheduled check; fi
  done
}

cmd_snapshots() {
  require RESTIC_REPOSITORY RESTIC_PASSWORD
  restic snapshots --no-lock --host "$RESTIC_HOST" --compact
}

cmd_snapshot_info() {
  parse_restore_options "$@"
  require RESTIC_REPOSITORY RESTIC_PASSWORD
  local id bytes status=0
  id=$(restic_snapshot_id "$TAG" "$SNAPSHOT")
  bytes=$(snapshot_bytes "$id")
  describe_snapshot "$id" "$bytes" || status=$?
  ((status == 0 || status == 5 || status == 6)) || fail "The snapshot's report could not be read."
}

# Owner's PC (infra/drill/compose.yaml): copies the daily snapshots into a repository in a folder
# there, so the backups survive the loss of the server and its key. The source is only read:
# `--no-lock` is what lets a read-only key work, and it applies to the source alone (the copy
# still locks its destination). Both repositories use the same password.
cmd_offsite_copy() {
  local first=no future
  case ${1:-} in
    "") ;;
    --first) first=yes ;;
    *) fail "Unknown option $1." ;;
  esac
  # MBOARD_OFFSITE_DIR is the folder on the PC; it is only checked here, compose mounts it.
  require RESTIC_REPOSITORY RESTIC_PASSWORD MBOARD_OFFSITE_DIR
  [[ $RESTIC_REPOSITORY != "$OFFSITE_DIR" ]] || fail "The source and the copy are the same repository."
  [[ -d $OFFSITE_DIR && -w $OFFSITE_DIR ]] ||
    fail "The folder for the copy is not mounted or not writable (MBOARD_OFFSITE_DIR in .env.ops)."
  export RESTIC_FROM_REPOSITORY=$RESTIC_REPOSITORY RESTIC_FROM_PASSWORD=$RESTIC_PASSWORD
  if [[ -f $OFFSITE_DIR/config ]]; then
    restic -r "$OFFSITE_DIR" unlock >/dev/null
  elif [[ -n $(find "$OFFSITE_DIR" -mindepth 1 -print -quit) ]]; then
    fail "The folder for the copy holds other files. Choose an empty folder."
  elif [[ $first == no ]]; then
    # Docker Desktop creates a missing folder, so a wrong path or a disk that is not connected
    # would look like an empty one.
    fail "There is no copy in this folder yet. Is it the right folder, and is its disk connected? To start a new copy there: offsite-copy --first"
  else
    # The same chunker parameters, so unchanged files are stored once.
    restic -r "$OFFSITE_DIR" --no-lock init --copy-chunker-params >/dev/null ||
      fail "The repository for the copy could not be created."
    log "Created the repository for the copy."
  fi
  log "Copying new snapshots. The first run downloads everything."
  restic -r "$OFFSITE_DIR" --no-lock copy --host "$RESTIC_HOST" --tag daily --quiet ||
    fail "The copy failed. What was already copied stays; run it again."
  restic -r "$OFFSITE_DIR" check >/dev/null || fail "The copy is damaged: restic check failed."
  # Retention counts from the newest snapshot. One dated in the future could push out real ones,
  # and a broken-into server could have written it, so nothing is removed then.
  future=$(restic -r "$OFFSITE_DIR" snapshots --json |
    node -e 'let s="";process.stdin.on("data",(d)=>s+=d).on("end",()=>process.stdout.write(String(JSON.parse(s).filter((x)=>Date.parse(x.time)>Date.now()+864e5).length)))')
  if [[ $future == 0 ]]; then
    restic -r "$OFFSITE_DIR" forget --host "$RESTIC_HOST" --tag daily --keep-within 1m \
      --keep-monthly 24 --prune --quiet >/dev/null || fail "Old snapshots of the copy could not be removed."
  else
    log "WARNING: $future snapshot(s) are dated in the future. Nothing was removed from the copy; find out why before you trust them."
  fi
  restic -r "$OFFSITE_DIR" snapshots --compact
  log "Offsite copy finished and checked."
}

cmd_storage_verify() { ops_on "$DB_NAME" storage-verify; }
# Lost phone and backup codes (M12b, ADR-027). Works while the web and the worker run; prints
# counts only. Exit codes: 0 reset, 3 unknown address, 4 no two-factor on that account.
cmd_reset_two_factor() {
  (($# == 1)) || fail "Usage: mboard-ops reset-two-factor <email>"
  ops_on "$DB_NAME" reset-two-factor "$1"
}

# Withdrawing a person's access and giving it back (M12g, ADR-031): what Administration does, for
# when nobody can sign in there. Works while the web and the worker run; prints counts only. Exit
# codes: 0 done, 3 unknown address, 4 nothing to change, 5 the last administrator.
cmd_withdraw_access() {
  (($# == 1)) || fail "Usage: mboard-ops withdraw-access <email>"
  ops_on "$DB_NAME" withdraw-access "$1"
}
cmd_restore_access() {
  (($# == 1)) || fail "Usage: mboard-ops restore-access <email>"
  ops_on "$DB_NAME" restore-access "$1"
}
cmd_counts() { pg_env; ops_on "$DB_NAME" counts; }

cmd_telemetry_report() { pg_env; ops_on "$DB_NAME" telemetry-report; }

parse_restore_options() {
  TAG=daily SNAPSHOT="" CLEANUP=no UNREADABLE=no
  while (($#)); do
    case $1 in
      --tag) TAG=${2:-}; shift 2 ;;
      --snapshot) SNAPSHOT=${2:-}; shift 2 ;;
      --cleanup) CLEANUP=yes; shift ;;
      --current-database-unreadable) UNREADABLE=yes; shift ;;
      *) fail "Unknown option $1." ;;
    esac
  done
  [[ $TAG == daily || $TAG == transfer ]] || fail "--tag must be daily or transfer."
}

cmd_restore_drill() {
  parse_restore_options "$@"
  require RESTIC_REPOSITORY RESTIC_PASSWORD
  pg_env
  local id name target storage result=0
  id=$(restic_snapshot_id "$TAG" "$SNAPSHOT")
  name="mboard_drill_$(date +%Y%m%d_%H%M%S)"
  target="$WORK_DIR/drill"
  log "Restore drill of snapshot $id into the new database $name."
  restic_restore "$id" "$target"
  create_database "$name" no
  restore_dump "$target$STAGING_DIR/database.dump" "$name"
  ops_on "$name" report >"$WORK_DIR/drill-report.json"
  ops compare "$target$STAGING_DIR/report.json" "$WORK_DIR/drill-report.json" || result=1
  storage="$target$STORAGE_DIR"
  mkdir -p "$storage"
  MBOARD_STORAGE_DIR=$storage ops_on "$name" storage-verify || result=1
  ops_on "$name" counts || result=1
  rm -rf "$target" "$WORK_DIR/drill-report.json"
  if [[ $CLEANUP == yes ]]; then
    dropdb "$name"
    log "Drill database $name dropped."
  else
    log "Drill database $name kept for inspection; remove it with: mboard-ops drill-cleanup $name"
  fi
  if ((result == 0)); then log "Restore drill PASSED for snapshot $id."; else log "Restore drill FAILED for snapshot $id."; fi
  return "$result"
}

cmd_drill_cleanup() {
  local name=${1:-}
  [[ $name =~ ^mboard_drill_[0-9]{8}_[0-9]{6}$ ]] || fail "Only mboard_drill_* databases can be removed here."
  pg_env
  dropdb "$name"
  log "Drill database $name dropped."
}

# Owner's PC: reads only the two migrator lines of the mounted development env file itself. The
# source database is mboard_dev; MBOARD_TRANSFER_SOURCE_DB exists for the CI round-trip test only.
cmd_transfer_export() {
  require RESTIC_REPOSITORY RESTIC_PASSWORD
  local env_file=/run/mboard/dev.env source_db=${MBOARD_TRANSFER_SOURCE_DB:-mboard_dev}
  valid_database_name "$source_db" || fail "Invalid source database name."
  if [[ -r $env_file ]]; then
    MBOARD_DB_MIGRATOR_USER=$(sed -n 's/^MBOARD_DB_MIGRATOR_USER=//p' "$env_file" | tr -d '\r"')
    MBOARD_DB_MIGRATOR_PASSWORD=$(sed -n 's/^MBOARD_DB_MIGRATOR_PASSWORD=//p' "$env_file" | tr -d '\r"')
    export MBOARD_DB_MIGRATOR_USER MBOARD_DB_MIGRATOR_PASSWORD
  fi
  require MBOARD_DB_MIGRATOR_USER MBOARD_DB_MIGRATOR_PASSWORD
  pg_env
  rm -rf "$STAGING_DIR"
  mkdir -p "$STAGING_DIR"
  log "Dumping $source_db (read-only)."
  ops_on "$source_db" dump "$STAGING_DIR/database.dump" "$STAGING_DIR/report.json"
  ops_on "$source_db" counts
  local summary snapshot
  summary=$(restic backup --host "$RESTIC_HOST" --tag transfer --json --quiet \
    "$STAGING_DIR" "$STORAGE_DIR" | grep '"message_type":"summary"') || fail "The upload failed."
  snapshot=$(sed -n 's/.*"snapshot_id":"\([0-9a-f]\{8\}\).*/\1/p' <<<"$summary")
  rm -rf "$STAGING_DIR"
  log "Transfer snapshot $snapshot uploaded. Nothing in $source_db or the storage directory was changed."
}

cmd_initial_transfer() {
  parse_restore_options --tag transfer "$@"
  require RESTIC_REPOSITORY RESTIC_PASSWORD
  pg_env
  take_lock
  database_exists "$DB_NAME" || fail "The production database does not exist."
  ops_on "$DB_NAME" transfer-check || fail "The initial transfer only fills an empty production database."
  storage_is_empty || fail "The production storage volume already holds files; the transfer refuses to mix them."
  require_application_stopped "$DB_NAME"
  local id target
  id=$(restic_snapshot_id transfer "$SNAPSHOT")
  target="$WORK_DIR/transfer"
  restic_restore "$id" "$target"
  log "Replacing the empty production database with transfer snapshot $id."
  dropdb "$DB_NAME"
  create_database "$DB_NAME" yes
  restore_dump "$target$STAGING_DIR/database.dump" "$DB_NAME"
  ops_on "$DB_NAME" report >"$WORK_DIR/transfer-report.json"
  ops compare "$target$STAGING_DIR/report.json" "$WORK_DIR/transfer-report.json" ||
    fail "The restored database differs from the transfer dump. Nothing else was done."
  copy_storage "$target$STORAGE_DIR" "$STORAGE_DIR"
  rm -rf "$target" "$WORK_DIR/transfer-report.json"
  cmd_migrate
  ops_on "$DB_NAME" purge-after-transfer
  ops_on "$DB_NAME" storage-verify || log "WARNING: storage verification found differences (see above)."
  ops_on "$DB_NAME" counts
  log "Initial transfer finished. Start the application: scripts/mboard-compose.sh up -d --wait"
}

print_restore_checks() {
  cat <<'EOF'

Check these now. The restore brought them back as they were when the backup was made:
  - Passwords changed since then: the old one works again. Change it again.
  - Guest links revoked since then are open again, newer ones are gone (Settings > Guest links).
  - Access taken away and invitations revoked since then (Settings > Administration).
  - Two-factor sign-in turned on, off or renewed since then, with its backup codes.
  - BMW will ask for a new sign-in (Settings > BMW CarData).
Everyone was signed out, and every device is asked for its two-factor code again.

EOF
}

cmd_disaster_restore() {
  parse_restore_options "$@"
  require RESTIC_REPOSITORY RESTIC_PASSWORD
  pg_env
  take_lock
  require_application_stopped "$DB_NAME"
  local id target confirmation aside bytes free database_bytes=0 storage_bytes status=0
  id=$(restic_snapshot_id "$TAG" "$SNAPSHOT")
  bytes=$(snapshot_bytes "$id")
  printf 'This replaces the production database and stored files with this snapshot:\n'
  describe_snapshot "$id" "$bytes" || status=$?
  case $status in
    0) ;;
    5)
      [[ -n $SNAPSHOT ]] ||
        fail "The newest snapshot has no account. Choose one with --snapshot (mboard-ops snapshots); nothing was changed."
      printf 'WARNING: this snapshot has NO account. Everything in production would be lost.\n'
      ;;
    6) fail "The snapshot comes from a newer MBoard version. Deploy that version first; nothing was changed." ;;
    *) fail "The snapshot's report could not be read; nothing was changed." ;;
  esac
  # Before anything is written: the unpacked snapshot, its files copied into place, and the current
  # database's dump and files moved aside, all on the same disk.
  if database_exists "$DB_NAME"; then
    database_bytes=$(ops_on "$DB_NAME" database-size) || {
      [[ $UNREADABLE == yes ]] ||
        fail "The current database can't be read; nothing was changed. If it is really lost, add --current-database-unreadable."
      database_bytes=0
    }
  fi
  storage_bytes=$(directory_bytes "$STORAGE_DIR")
  require_space $((2 * bytes + database_bytes + storage_bytes)) "for the restore"
  printf 'Type RESTORE %s to continue: ' "$DB_NAME"
  read -r confirmation || true
  [[ $confirmation == "RESTORE $DB_NAME" ]] || fail "Not confirmed; nothing was changed."
  target="$WORK_DIR/disaster"
  restic_restore "$id" "$target"
  aside="$WORK_DIR/pre-restore-$(date +%Y%m%d_%H%M%S)"
  mkdir -p "$aside"
  if database_exists "$DB_NAME"; then
    # The safety copy of what is live now. Without it nothing is dropped.
    free=$(free_bytes "$WORK_DIR")
    if ((free >= bytes + database_bytes + storage_bytes + SPACE_MARGIN_BYTES)) &&
      pg_dump --format=custom --file="$aside/database.dump" --dbname="$DB_NAME"; then
      log "The current database was dumped to $aside/database.dump (work volume)."
    elif [[ $UNREADABLE == yes ]]; then
      rm -f "$aside/database.dump"
      log "WARNING: the current database could not be dumped. Going on without a copy of it (--current-database-unreadable)."
    else
      rm -rf "$aside" "$target"
      fail "The current database could not be dumped, so it was NOT dropped and nothing was changed. Check the free disk space (df -h /) and run the restore again. Only if the database is really unreadable, add --current-database-unreadable."
    fi
    dropdb "$DB_NAME"
  else
    log "There was no current database to dump."
  fi
  find "$STORAGE_DIR" -mindepth 1 -maxdepth 1 -exec mv -t "$aside" {} +
  log "The previous files were moved to $aside (work volume)."
  create_database "$DB_NAME" yes
  restore_dump "$target$STAGING_DIR/database.dump" "$DB_NAME"
  ops_on "$DB_NAME" report >"$WORK_DIR/disaster-report.json"
  ops compare "$target$STAGING_DIR/report.json" "$WORK_DIR/disaster-report.json" ||
    log "WARNING: the restored database differs from the snapshot's report."
  copy_storage "$target$STORAGE_DIR" "$STORAGE_DIR"
  rm -rf "$target" "$WORK_DIR/disaster-report.json"
  cmd_migrate
  ops_on "$DB_NAME" purge-after-restore
  ops_on "$DB_NAME" storage-verify || log "WARNING: storage verification found differences (see above)."
  ops_on "$DB_NAME" counts
  print_restore_checks
  log "Disaster restore finished. Start the application, then remove $aside once everything works."
}

main() {
  local command=${1:-help}
  shift || true
  mkdir -p "$WORK_DIR"
  case $command in
    migrate) cmd_migrate ;;
    init-repository) cmd_init_repository ;;
    backup) cmd_backup "$@" ;;
    backup-loop) cmd_backup_loop ;;
    check) cmd_check ;;
    snapshots) cmd_snapshots ;;
    snapshot-info) cmd_snapshot_info "$@" ;;
    offsite-copy) cmd_offsite_copy "$@" ;;
    storage-verify) cmd_storage_verify ;;
    counts) cmd_counts ;;
    telemetry-report) cmd_telemetry_report ;;
    restore-drill) cmd_restore_drill "$@" ;;
    drill-cleanup) cmd_drill_cleanup "$@" ;;
    transfer-export) cmd_transfer_export ;;
    initial-transfer) cmd_initial_transfer "$@" ;;
    disaster-restore) cmd_disaster_restore "$@" ;;
    reset-two-factor) cmd_reset_two_factor "$@" ;;
    withdraw-access) cmd_withdraw_access "$@" ;;
    restore-access) cmd_restore_access "$@" ;;
    help | --help | -h) sed -n '2,/^set -/p' "$OPS_DIR/mboard-ops.sh" | sed '$d; s/^# \{0,1\}//' ;;
    *) fail "Unknown command $command. Run: mboard-ops help" ;;
  esac
}

# Sourced by infra/smoke/ops-tests.sh, which calls single functions.
if [[ ${BASH_SOURCE[0]} == "$0" ]]; then main "$@"; fi
