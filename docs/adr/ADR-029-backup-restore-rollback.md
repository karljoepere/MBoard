# ADR-029 — Backup retention, restore safety, rollback and the off-server copy

Status: implemented on `feat/m12e-ops-fixes` (Milestone 12e), pending review. Owner decisions of 27 Dec 2026. Amends ADR-026 (retention, backup time, rollback).

## Context

ADR-026 set up daily restic backups, a disaster restore and versioned deploys. An independent review of the operations tooling led to stricter rules for the moments when they are needed: a release that has to be undone, several backups on one day, a nearly full disk, a new server.

## Decisions

### Rollback runs with the previous version's image

`scripts/rollback.sh <previous version> <snapshot id>` stops the web, the worker and the backup service, checks out the previous tag, and runs `disaster-restore` with **that version's tools image** and compose file. The restore ends with that image's migrations, so a newer migration can't be applied again. Only then does `.env.version` switch, and the previous version starts.

- `deploy.sh` prints the exact command, also when it fails after the backup, and keeps the previous version and snapshot in `.env.rollback`. A second deploy of the same version keeps the first record: its own backup already has the new schema.
- Compose prefers a variable of the shell to every `--env-file`, and of several files the last one wins (checked with Compose 5.8). Both scripts therefore drop `MBOARD_VERSION` from the shell and name the version file last.
- Images older than `v0.16.0` don't sign anyone out after a restore, so the script does it itself.

### Every backup of the last 14 days stays

`restic forget --keep-within 14d --keep-daily 7 --keep-weekly 4 --keep-monthly 3`. `--keep-daily` alone keeps only the newest snapshot of a day, so any later backup removed the one a deploy had just made.

- **Why not a separate retention for deploy backups:** `--keep-within` protects deploy backups and backups made by hand alike, with one rule and one tag to restore from. `--keep-last n` would only move the limit to the n-th retry.
- A deploy's backup has the tags `daily` and `deploy`. The second is only a label for the list. It stays a normal restore point, because it is often the newest state.
- Cost: up to 14 days of extra dumps. Stored files are deduplicated.

### A database without accounts is not backed up

The backup stops with `empty_database` (exit 4, `/fail`). On a new server before its restore, such a snapshot would become the newest one and be offered by the next restore. Refusing is simpler than another tag, and the alarm is right: nothing is protected yet. A deploy treats exit 4 as "nothing to back up" and goes on. A restore also never picks a snapshot without accounts by default, which covers backups made by older versions.

### The disaster restore stops before it can lose anything

- One lock covers backup, check, disaster restore and initial transfer for their whole run.
- Before the confirmation it shows the snapshot's time (Tallinn), size, tags, users, vehicles and version, and refuses a snapshot from a newer version than its own.
- It checks the free space for the whole restore before it asks, before it unpacks, and again before the safety dump. If that dump fails, it stops before `dropdb`. Only `--current-database-unreadable` goes on, and the log then says that no copy exists.
- At the end it deletes all sessions and verification rows. Two-factor sign-in stays on: its secrets belong to the same environment.

### Locks and timeouts

`restic unlock` runs before `backup` and `check`. It removes only stale locks: those of a dead process in the same container, and others after 30 minutes. Exit 11 is reported as `repository_locked`. Migrations and operations commands have no statement timeout, because their work grows with the data, but wait at most 15 seconds for a lock. The web and the worker keep their 10-second limit.

### The backup runs at 02:10

The clocks change between 03:00 and 04:00, so 02:10 exists exactly once on every day. For any other setting the scheduler moves a time that doesn't exist to the next hour that does, and each scheduled run is a process of its own.

### A deploy succeeds only if everything runs

Before the switch a failure leaves the version, the settings **and the clone's files** as they were. After the start, Caddy validates and reloads its files, and the worker and the backup service must keep running without a restart for 20 seconds. That check needs no change in the images, so it also works for a rollback to an older version; a heartbeat file would not. After a success, MBoard release images older than the previous version are removed, and nothing else.

### Low disk space is a backup failure

Below 15 % free, the daily backup is saved and then reports `disk_low` (`/fail`). Administration › Health uses the same limit. A deploy's backup skips the check: the deploy has just pulled images and removes old ones at its end.

### Memory limits for a 4 GB server

| Service | Limit | Reason |
| --- | --- | --- |
| Caddy | 256 MB | Streams; uses about 50 MB |
| Web | 1 GB | Photo processing: about 500 MB measured for eight very large photos at once |
| Worker | 512 MB | Small batches |
| PostgreSQL | 1 GB | 128 MB shared buffers; the rest is mostly page cache, which it gives back |
| Backup | 768 MB | restic, `pg_dump` and Node |
| `migrate`, `tools` | 768 MB | One-off; the others are far below their limits then |

The five permanent services add up to 3.5 GB, less than the server has. The limits reserve nothing; they make sure that a runaway service is stopped itself and doesn't take PostgreSQL with it.

### The off-server copy

Every three months, after the restore drill, `offsite-copy` copies the daily snapshots from Backblaze to a restic repository on the owner's PC.

- **Read-only key:** `restic copy --no-lock` reads the source without writing a lock; the option applies to the source only, and the copy still locks its destination. Without it, restic waits for a lock it can't write. The price is that a clean-up of the source at the same moment could make the copy fail, so it runs during the day and can be repeated.
- **Same password** as the backups. A second one would protect only against someone who has the PC's disk **and** the first password, and it could be lost.
- **Retention:** the last month and one a month for two years. A copy at home is cheap, and a mistake that is found late can still be undone. If a snapshot is dated in the future, nothing is removed, because it could push out real ones.
- **Starting a new copy needs `--first`.** Docker Desktop creates a missing folder, so a disk that is not connected would otherwise look like a fresh start.
- New repositories take over the source's chunker parameters, so unchanged files are stored once.

### Releases

The "Images" workflow publishes only a commit of `main` whose CI run succeeded. The actions of both workflows are pinned by commit, with the version as a comment.

## Consequences

- No migration and no new dependency.
- `MBOARD_BACKUP_TIME=03:10` in an existing `.env.production` still wins over the new default; the owner changes it once.
- The first deploy of `v0.16.0` makes its backup with the `v0.15.0` image: an ordinary daily backup under the old retention. The new retention applies from the next backup on.
- The way back is tested against the previous release's published images on every pull request (`infra/smoke/rollback-smoke.sh`).
