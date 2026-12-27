#!/usr/bin/env bash
# Tests of infra/ops/mboard-ops.sh in the real tools image (Milestone 12e): the scheduler on days
# when the clocks change, retention over a simulated history, restic locks and disk space. No
# database, no network: local restic repositories inside throwaway containers.
#
#   infra/smoke/ops-tests.sh [tools image]
#
# The script is mounted from the working tree, so a change can be tested without a new image. What
# needs PostgreSQL (failed safety dump, empty database, sessions) is in production-smoke.sh.
set -Eeuo pipefail

if [[ ${1:-} != --inside ]]; then
  export MSYS_NO_PATHCONV=1
  cd "$(dirname "$0")/../.."
  image=${1:-ghcr.io/karljoepere/mboard-tools:local-smoke}
  root=$PWD
  if command -v cygpath >/dev/null; then root=$(cygpath -m "$root"); fi
  # Independent groups, each in its own container, at the same time.
  results=$(mktemp -d)
  trap 'rm -rf "$results"' EXIT
  groups=(schedule retention locks offsite disk)
  pids=()
  for group in "${groups[@]}"; do
    docker run --rm --network none --tmpfs /var/lib/mboard/small:size=300m,mode=1777 \
      -v "$root/infra/ops:/opt/mboard-ops:ro" -v "$root/infra/smoke:/tests:ro" \
      --entrypoint bash "$image" /tests/ops-tests.sh --inside "$group" >"$results/$group" 2>&1 &
    pids+=($!)
  done
  failed=0
  for index in "${!groups[@]}"; do
    status=0
    wait "${pids[index]}" || status=$?
    printf '\n== %s\n' "${groups[index]}"
    cat "$results/${groups[index]}"
    ((status == 0)) || failed=1
  done
  exit "$failed"
fi

# --- inside the container -------------------------------------------------------------------------
export RESTIC_REPOSITORY=/tmp/repository RESTIC_PASSWORD=synthetic RESTIC_CACHE_DIR=/tmp/cache
export MBOARD_OFFSITE_REPOSITORY=/tmp/offsite MBOARD_STORAGE_DIR=/tmp/storage MBOARD_WORK_DIR=${WORK:-/tmp/work}
mkdir -p "$MBOARD_STORAGE_DIR" "$MBOARD_WORK_DIR"
# shellcheck source=infra/ops/mboard-ops.sh
source /opt/mboard-ops/mboard-ops.sh
set +e

failures=0
check() {
  local label=$1
  shift
  if "$@"; then printf '  ok    %s\n' "$label"; else
    printf '  FAIL  %s\n' "$label"
    failures=$((failures + 1))
  fi
}
equal() { [[ $1 == "$2" ]] || { printf '        expected: %s\n        got:      %s\n' "$2" "$1"; return 1; }; }

# The database steps are replaced; restic is real.
pg_env() { :; }
RECORDED=/tmp/recorded PINGS=/tmp/pings ACCOUNTS=1
record_backup() { echo "$*" >>"$RECORDED"; }
ping_healthchecks() { echo "ping$1" >>"$PINGS"; }
ops_on() { echo dump >"$3" && echo '{"tables":{}}' >"$4"; }
ops() { echo "$ACCOUNTS"; }
backup() { rm -f "$RECORDED" "$PINGS"; (cmd_backup "$@") >/tmp/output 2>&1; }
snapshot_times() { restic snapshots --no-lock --json | node -e 'let s="";process.stdin.on("data",(d)=>s+=d).on("end",()=>{for(const x of JSON.parse(s)) console.log(x.time.slice(0,16)+" "+x.tags.join("+"))})'; }

test_schedule() {

  # A virtual clock: `sleep` moves it forward, a backup takes ten minutes.
  now_epoch() { cat /tmp/clock; }
  sleep() { echo $(($(cat /tmp/clock) + $1)) >/tmp/clock; }
  run_scheduled() {
    date -d "@$(cat /tmp/clock)" "+%F %H:%M $1" >>/tmp/runs
    echo $(($(cat /tmp/clock) + 600)) >/tmp/clock
    [[ $(wc -l </tmp/runs) -lt 6 ]] || exit 0
  }
  runs() {
    date -d "$1" +%s >/tmp/clock
    : >/tmp/runs
    (MBOARD_BACKUP_TIME=$2 cmd_backup_loop) >/tmp/loop 2>&1
    tr '\n' ',' </tmp/runs
  }
  export TZ=Europe/Tallinn
  check "the default time is 02:10" bash -c 'grep -q "MBOARD_BACKUP_TIME:-02:10" /opt/mboard-ops/mboard-ops.sh'
  check "clocks forward (28 Mar 2027), 02:10: one backup a day, the check after Sunday's" equal \
    "$(runs "2027-03-26 12:00" 02:10)" \
    "2027-03-27 02:10 backup,2027-03-28 02:10 backup,2027-03-28 02:20 check,2027-03-29 02:10 backup,2027-03-30 02:10 backup,2027-03-31 02:10 backup,"
  check "clocks forward, 03:10 does not exist: 04:10 instead, and the scheduler goes on" equal \
    "$(runs "2027-03-26 12:00" 03:10)" \
    "2027-03-27 03:10 backup,2027-03-28 04:10 backup,2027-03-28 04:20 check,2027-03-29 03:10 backup,2027-03-30 03:10 backup,2027-03-31 03:10 backup,"
  check "started on that Sunday before the missing hour, it still runs that day" equal \
    "$(runs "2027-03-28 01:00" 03:10 | cut -d, -f1)" "2027-03-28 04:10 backup"
  check "clocks back (31 Oct 2027), 02:10: one backup a day" equal \
    "$(runs "2027-10-29 12:00" 02:10)" \
    "2027-10-30 02:10 backup,2027-10-31 02:10 backup,2027-10-31 02:20 check,2027-11-01 02:10 backup,2027-11-02 02:10 backup,2027-11-03 02:10 backup,"
  check "clocks back, 03:10 exists twice: still one backup that day" equal \
    "$(runs "2027-10-29 12:00" 03:10 | tr ',' '\n' | grep -c "2027-10-31 .* backup")" 1
}

test_retention() {
  restic init -q
  echo data >/tmp/storage/file
  # In the past (restic ignores future dates here): twelve days of 03:10 backups, then a deploy at 14:00 and two more on the same day.
  local day
  add() { restic -q backup --host mboard --tag "$2" --time "$1" "$STAGING_DIR" "$STORAGE_DIR"; }
  mkdir -p "$STAGING_DIR"
  for day in $(seq 1 12); do add "$(printf '2026-06-%02d 03:10:00' "$day")" daily; done
  add "2026-06-12 14:00:00" daily,deploy
  forget_old_snapshots
  add "2026-06-12 14:20:00" daily
  forget_old_snapshots
  add "2026-06-12 18:00:00" daily
  forget_old_snapshots
  check "the deploy's backup survives two later backups of the same day" \
    grep -q "2026-06-12T14:00 daily+deploy" <(snapshot_times)
  check "so do the day's other backups" equal "$(snapshot_times | grep -c 2026-06-12)" 4
  for day in $(seq 13 25); do
    add "$(printf '2026-06-%02d 02:10:00' "$day")" daily
    add "$(printf '2026-06-%02d 12:00:00' "$day")" daily
  done
  forget_old_snapshots
  check "it is still there 13 days later, after 26 more backups" \
    grep -q "2026-06-12T14:00 daily+deploy" <(snapshot_times)
  for day in $(seq 1 31); do add "$(printf '2026-07-%02d 02:10:00' "$day")" daily; done
  forget_old_snapshots
  check "after more than 14 days it goes, and the history stays bounded" \
    bash -c 'echo "$0" >/tmp/output; ! grep -q deploy <<<"$0" && [[ $(wc -l <<<"$0") -le 21 ]]' "$(snapshot_times)"
  check "the default restore point is the newest daily snapshot" equal \
    "$(restic_snapshot_id daily "")" \
    "$(restic snapshots --no-lock --json | node -e 'let s="";process.stdin.on("data",(d)=>s+=d).on("end",()=>process.stdout.write(JSON.parse(s).at(-1).short_id))')"
}

# A restic that holds its lock until it is stopped (file descriptor 8 is its input).
hold_lock() {
  mkfifo /tmp/pipe 2>/dev/null
  restic -q backup --host mboard --tag other --stdin </tmp/pipe &
  HOLDER=$!
  exec 8>/tmp/pipe
  for _ in $(seq 50); do [[ -z $(restic list locks --no-lock) ]] || break; sleep 0.1; done
}
# A lock whose process is gone, as a crash leaves it.
leave_lock() {
  hold_lock
  kill -KILL "$HOLDER"
  exec 8>&-
  wait "$HOLDER" 2>/dev/null
}

test_locks() {
  restic init -q
  echo data >/tmp/storage/file
  leave_lock
  check "a killed restic leaves a lock" equal "$(find /tmp/repository/locks -type f | wc -l)" 1
  restic check >/dev/null 2>&1
  check "which stops restic (exit 11)" equal $? 11
  backup
  check "a backup removes the stale lock and succeeds" grep -q "^ok " "$RECORDED"
  leave_lock
  rm -f "$RECORDED"
  (cmd_check) >/tmp/output 2>&1
  check "so does the check" equal $? 0
  # The lock of a restic that still runs must be respected, and has its own code.
  hold_lock
  (cmd_check) >/tmp/output 2>&1
  check "a lock that is still valid fails the check as repository_locked" \
    grep -q "failed repository_locked" "$RECORDED"
  backup
  check "and the backup's clean-up, whose snapshot is saved" \
    bash -c 'grep -q "failed repository_locked" "$1" && grep -q "was saved" /tmp/output' _ "$RECORDED"
  exec 8>&-
  wait "$HOLDER"
  (
    exec 7>"$WORK_DIR/backup.lock"
    flock 7
    sleep 4
  ) &
  sleep 1
  mkdir -p "$STAGING_DIR" && echo dump >"$STAGING_DIR/database.dump"
  backup
  check "a second backup is refused while one runs, without touching its files" \
    bash -c 'grep -q "is running" /tmp/output && [[ -f $1 ]]' _ "$STAGING_DIR/database.dump"
  for command in cmd_check cmd_disaster_restore cmd_initial_transfer; do
    ($command) >/tmp/output 2>&1
    check "$command is refused too" grep -q "is running" /tmp/output
  done
  wait
  RESTIC_PASSWORD=wrong backup
  check "a failed upload leaves no unencrypted dump behind" \
    bash -c 'grep -q "failed upload_failed" "$1" && [[ ! -e $2 ]]' _ "$RECORDED" "$STAGING_DIR"
  local before
  before=$(snapshot_times | wc -l)
  ACCOUNTS=0 backup
  check "a database without accounts is refused with exit 4" equal $? 4
  check "with its own code, a /fail ping, no snapshot and no dump left" bash -c \
    'grep -q "failed empty_database" "$1" && grep -q ping/fail "$2" && [[ $3 == "$4" && ! -e $5 ]]' \
    _ "$RECORDED" "$PINGS" "$before" "$(snapshot_times | wc -l)" "$STAGING_DIR"
}

test_offsite() {
  local source=/tmp/repository copy=$OFFSITE_DIR size
  restic init -q
  head -c 3000000 /dev/urandom >/tmp/storage/file
  backup && backup --deploy
  restic -q backup --host mboard --tag transfer /tmp/storage
  chmod -R a-w "$source"
  check "the source is read-only for this user" bash -c '! touch "$0/locks/x" 2>/dev/null' "$source"
  offsite() { (cmd_offsite_copy "$@") >/tmp/output 2>&1; }
  offsite --first
  check "without the folder's setting nothing happens" grep -q "MBOARD_OFFSITE_DIR is not set" /tmp/output
  export MBOARD_OFFSITE_DIR=D:/synthetic
  offsite --first
  check "a folder that isn't there is an error" grep -q "not mounted" /tmp/output
  mkdir "$copy" && touch "$copy/other"
  offsite --first
  check "a folder with other files is refused" grep -q "holds other files" /tmp/output
  rm "$copy/other"
  offsite
  check "an empty folder needs --first (a disk that is not connected looks the same)" bash -c \
    'grep -q "There is no copy in this folder yet" /tmp/output && [[ -z $(ls -A "$0") ]]' "$copy"
  offsite --first
  check "the copy works with a read-only source" equal $? 0
  check "it holds the daily and deploy snapshots, not the transfer" equal \
    "$(restic -r "$copy" snapshots --json --no-lock | node -e 'let s="";process.stdin.on("data",(d)=>s+=d).on("end",()=>console.log(JSON.parse(s).map((x)=>x.tags.join("+")).join(" ")))')" \
    "daily daily+deploy"
  size=$(du -sk "$copy" | cut -f1)
  offsite
  check "a second run copies nothing again" bash -c '(($1 - $2 < 50))' _ "$(du -sk "$copy" | cut -f1)" "$size"
  restic -r "$copy" restore latest --target /tmp/restored >/dev/null
  check "a file restored from the copy is identical" cmp -s /tmp/restored/tmp/storage/file /tmp/storage/file
  check "the source kept no lock and was not written" equal "$(find "$source/locks" -type f | wc -l)" 0
  # Two and a half years of quarterly copies: one snapshot a month for two years stays.
  local month
  mkdir -p "$STAGING_DIR"
  for month in $(seq 0 29); do
    restic -r "$copy" -q backup --host mboard --tag daily --time "$(date -d "2024-01-15 + $month month" "+%F 02:10:00")" "$STAGING_DIR" "$STORAGE_DIR"
  done
  offsite
  check "the copy keeps at most 24 monthly snapshots and the last month's" bash -c '(($1 >= 24 && $1 <= 26))' _ \
    "$(restic -r "$copy" snapshots --json --no-lock | node -e 'let s="";process.stdin.on("data",(d)=>s+=d).on("end",()=>console.log(JSON.parse(s).length))')"
  restic -r "$copy" -q backup --host mboard --tag daily --time "2099-01-01 02:10:00" "$STORAGE_DIR"
  offsite
  check "a snapshot dated in the future stops the clean-up" grep -q "dated in the future" /tmp/output
}

test_disk() {
  restic init -q
  echo data >/tmp/storage/file
  # MIN_FREE_PERCENT is read-only here, so the scheduled path runs with a fake disk.
  # shellcheck disable=SC2329 # called by the sourced script
  df() { printf 'Avail Size\n%s\n' "$FAKE_DF"; }
  FAKE_DF="15 100" backup
  check "15 % free is enough" equal "$(cat "$PINGS")" "ping"
  FAKE_DF="14 100" backup
  check "below 15 % the daily backup is saved but reports disk_low and pings /fail" equal \
    "$(sed 's/ok .*/ok/' "$RECORDED" | tr '\n' ' ')$(cat "$PINGS")" "ok failed disk_low ping/fail"
  check "its snapshot exists" equal "$(snapshot_times | wc -l)" 2
  FAKE_DF="14 100" backup --deploy
  check "a deploy's backup is not stopped by it" equal "$(cat "$PINGS")" "ping"
  unset -f df
  # A real, small disk (tmpfs of 300 MB): 200 MB stay free as a margin.
  head -c 150000000 /dev/zero >/tmp/storage/large
  backup
  (
    export MBOARD_WORK_DIR=/var/lib/mboard/small
    bash -c 'source /opt/mboard-ops/mboard-ops.sh; id=$(restic_snapshot_id daily ""); restic_restore "$id" "$WORK_DIR/x"'
  ) >/tmp/output 2>&1
  check "a snapshot that doesn't fit is not unpacked" bash -c \
    'grep -q "Not enough free disk space" /tmp/output && [[ -z $(find /var/lib/mboard/small -type f -name "*large*") ]]'
}

"test_$2"
if ((failures > 0)); then
  echo "$failures check(s) failed. Last output:"
  tail -n 25 /tmp/output 2>/dev/null
  exit 1
fi
