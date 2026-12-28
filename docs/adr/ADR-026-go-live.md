# ADR-026 — Go live for the owner: hosting, backups, hosted worker and the hosted BMW gate

Date: 2026-12-21
Status: Accepted (owner decisions of 12–14 Dec 2026); implemented in Milestone 12a, merged through PR #21 (`6afe89f`), tagged `v0.12.0`, live since 21 Dec 2026. Amended 21 Dec 2026 (hosting, below).

## Context

ROADMAP item 12 was split by the owner: **12a** puts MBoard on the internet for the owner (hosting, backups, the hosted worker, the data move); **12b** adds email reminders, two-factor sign-in, performance work and pilot findings. Until now MBoard ran only on the owner's PC, personal BMW mode was "owner-only, local", private files had no backup, the worker had no heartbeat, and production configuration was refused by design.

## Decisions (owner, 12–14 Dec 2026)

1. **Hosting:** OVHcloud VPS-1 (2 vCore, 4 GB, 40 GB NVMe, x86_64, EU), Ubuntu 24.04, Docker Compose. One server, no managed database, no Kubernetes.
2. **Domain:** `mboard.ee` at zone.ee DNS; `APP_BASE_URL=https://mboard.ee`.
3. **Images are built in CI**, never on the server. The repository is public since 14 Dec 2026 and the GHCR packages are public; the server keeps a read-only clone in `/opt/mboard` and pulls versioned images. **Nothing secret is ever committed.**
4. **Email:** Resend (free tier: 3,000 a month, 100 a day), sender `MBoard <no-reply@mboard.ee>`, no tracking.
5. **Backups:** restic, encrypted, to a private Backblaze B2 bucket (EU), daily; retention 7 daily, 4 weekly, 3 monthly.
6. **Alerts:** Healthchecks.io dead-man checks (backup, worker).
7. **The owner's real data moves to production** with the backup/restore tooling (which is also the first restore drill). `mboard_dev` stays frozen afterwards.
8. **Hosted personal BMW:** personal BMW mode is allowed in production for the exact owner email only. The owner's local copy never connects to BMW again. Reconnecting BMW on production is a separate, explicit owner action.
9. **Friends' BMW (recorded for M13, not built):** the owner decided on 14 Dec 2026 not to ask BMW for permission and accepts the risk; each friend gets their own client ID, BMW is enabled per person and can be disabled in one step. Until M13 the AGENTS.md friend prohibition stays.
10. **No access log** in the reverse proxy (it would record `/share/<secret>`); error logs only.
11. **Two-factor sign-in** is M12b.

## Implementation decisions

### Packaging and topology

- **One Dockerfile, three targets** (`linux/amd64`, bases pinned by version and digest): `web` (Next.js standalone, `node apps/web/server.js` on `0.0.0.0:3000`, user `node`), `worker` (the worker's production dependency closure, run from its TypeScript sources with `tsx`, user `node`) and `tools` (PostgreSQL 18.7's client tools, restic 0.20.0, the Node binary and the worker's workspace, user uid 1000). The tools image runs migrations, backups, drills, transfers and storage verification (`mboard-ops`). `tsx` moved from the worker's dev dependencies to its dependencies; that changes only the lockfile's classification, no package.
- **No secret at build time.** `next build` evaluates route modules, which validate the environment, so the web build gets placeholder values given to that one `RUN` (never `ENV`), all containing `build-sentinel`; the build fails if the marker appears anywhere in `.next`. The image runs with the real environment only.
- **`.next/static/media` copy kept.** The place list (`places-cities1000.tsv.gz`) is resolved by the server chunk as a Turbopack asset URL, so Next also copies it to `.next/static/media/` and serves it publicly. It is open GeoNames data (CC BY 4.0, ADR-023's accepted limitation). `place-list.ts` now reads it with a literal `new URL("../data/…", import.meta.url)` inside `readFile`, so the bundler traces exactly that file instead of the whole project.
- **`compose.production.yaml`** (the development `compose.yaml` is unchanged): Caddy, web, worker, PostgreSQL 18.7 and the backup service on one bridge network with the fixed subnet `10.240.12.0/24` (Caddy `10.240.12.10`, web `.20`, worker `.30`, PostgreSQL `.40`). Only Caddy publishes ports (80/443, TCP; HTTP/3 off so the firewall needs no UDP). Named volumes `mboard_production_{postgres_data,storage,caddy_data,caddy_config,ops_work}`; `restart: unless-stopped`; health checks; `stop_grace_period`; json-file logs at 10 MB × 3. Web and worker run read-only with `no-new-privileges` and no capabilities.
- **Production database:** `mboard`, owned by `mboard_migrator` (superuser in the container), logins `mboard_app` and `mboard_worker` (same names as development, so the migrations' grants apply unchanged). No test database or test login. Migration `0003` still creates the NOLOGIN role `mboard_test_worker` for its grants (an applied migration is never rewritten); it cannot sign in.
- **Settings:** `scripts/generate-production-env.sh` writes `.env.production` (0600) with fresh secrets and asks for the owner's values; `scripts/deploy.sh <tag>` writes `.env.version`; `scripts/mboard-compose.sh` runs compose with both. Compose passes each container only the variables it needs. A variable that is set but empty counts as unset in the web and the worker (compose passes `${NAME:-}` as an empty string).
- **The placeholder settings file** is `infra/production.env.example`. The prompt asked for `.env.production.example`; the coding agent's permission rules deny writing any `.env*` file, so the example lives under `infra/` (rename it if wanted).

### Reverse proxy and client addresses

- **Caddy 2.11** (2.11.7 at go-live, 2.11.9 since M12g)**:** automatic HTTPS for `MBOARD_DOMAIN`; `www` redirect and HSTS (`max-age=31536000; includeSubDomains`, no preload) are snippet files switched by `MBOARD_WWW_REDIRECT` and `MBOARD_HSTS` (both `off` until their prerequisites hold). `request_body max_size 25MB`; `reverse_proxy web:3000 { flush_interval -1 }`, no `encode`, no response timeout (a streamed export is never cut off or buffered); `read_header 15s`, `read_body 5m`, `idle 2m`. **No access log;** the error logger deletes `request>uri`, `request>headers` and `request>tls` (the URI can hold a guest secret, the cookies a session or the guest cookie). `Server` is removed.
- **Client IP:** Caddy (without `trusted_proxies`) replaces any client `X-Forwarded-For` with the peer address. The web reads `X-Forwarded-For` only when `TRUST_PROXY_HEADERS=true`, and Better Auth walks it from the right, skipping only `TRUSTED_PROXY_CIDRS` (`10.240.12.10/32`). Production requires both. Without them all clients share one rate-limit bucket.
- **IPv4 only.** The runbook creates only an A record: an AAAA record would bring IPv6 visitors through Docker's userland proxy, all with one internal address.

### Headers and CSP

- **App-wide nonce CSP** from `proxy.ts` (the `/share` routes keep their stricter policy): `default-src 'self'`; `script-src 'self' 'nonce-…' 'strict-dynamic'` (plus `'unsafe-eval'` only in `next dev`); `style-src 'self' 'unsafe-inline'` (React and Recharts set inline styles); images, fonts, connections and the manifest `'self'`; `worker-src 'none'`; `object-src 'none'`; `base-uri 'none'`; `form-action 'self'`; `frame-ancestors 'none'`. The nonce needs dynamic rendering, so the root layout awaits `connection()`; only `/icon.svg` and `/manifest.webmanifest` stay static. Zod 4 probes `new Function` once per page to decide whether to compile validators; the CSP blocks that probe (as it should) and the browser reports a violation, so `apps/web/instrumentation-client.ts` sets Zod's `jitless` option in the browser (the server keeps the default).
- **Every response:** `X-Content-Type-Options: nosniff`, `Referrer-Policy: strict-origin-when-cross-origin` (the routes that already sent `no-referrer` keep it), a `Permissions-Policy` denying accelerometer, Bluetooth, camera, display capture, geolocation, gyroscope, HID, magnetometer, microphone, MIDI, payment, serial and USB, and `Cross-Origin-Opener-Policy: same-origin`.
- **`GET /api/health`** without a session: `200 {"status":"ok"}` when `select 1` answers as the runtime role within 3 s, otherwise `503 {"status":"unavailable"}`; nothing else, `no-store`.

### Email

- Resend through plain `fetch` (`apps/web/lib/server/resend.ts`), behind `deliverActionEmail`, for email verification and password reset. 8 s timeout per attempt, one retry on a network error or 5xx with the same `Idempotency-Key`; the log records the event and status only; any failure is a generic error (fail closed). Plain text plus simple HTML without remote resources or tracking. Development and tests keep capture; tests stub `fetch`. Invitations are unchanged (a link the administrator copies).

### Backups and restores

- **Scheduler:** a small Bash loop in the `backup` service (`mboard-ops backup-loop`): daily at `MBOARD_BACKUP_TIME` (03:10 Europe/Tallinn), then `restic check --read-data-subset=5%` on Sundays. Chosen over host cron (the server stays a plain Docker host) and over a cron image (one more image to pin and trust).
- **One snapshot per backup:** `pg_dump --format=custom` as the migration owner and the database report (row count per table, MD5 checksums of the canonical tables, latest migration) of **the same exported snapshot** (`pg_export_snapshot()` + `pg_dump --snapshot`), then the storage directory, in one `restic backup --tag daily`. **Accepted window:** the files are read seconds after the dump's snapshot; a file uploaded in between is an orphan in a restore and a file deleted in between is missing; `storage-verify` reports both.
- **Retention:** `restic forget --tag daily --keep-daily 7 --keep-weekly 4 --keep-monthly 3 --prune` after each backup. The one-time `transfer` snapshot is kept until the owner removes it.
- **Status:** the backup row of `operations_status` (success time and bytes, or failure time and a bounded code), then the Healthchecks ping (`/fail` on failure). No request at all when the URL is unset.
- **Restores:** `restore-drill` (a new `mboard_drill_<time>` database and a temporary directory; compares the restored database with the snapshot's report, runs storage verification, prints counts; `--cleanup` drops it), `initial-transfer` and `disaster-restore` (typed `RESTORE mboard`, web and worker must be stopped, the previous dump and files are moved aside to the work volume). Restores use `pg_restore --no-owner` and leave out GRANT/REVOKE lines for roles the target cluster lacks (development's test roles); everything else must apply. Drills on the owner's PC use `infra/drill/compose.yaml` (project `mboard-drill`, volume `mboard_drill_postgres_data`) and read-only restic access (`--no-lock`), so a read-only B2 key suffices.
- **Initial transfer:** on the owner's PC, `transfer-export` dumps `mboard_dev` and copies `.mboard-storage/` into the same restic repository with the tag `transfer`, reading only the two migrator lines of the mounted `.env.local` itself. On the server, `initial-transfer` refuses a target with any account or file, or with the web or worker connected; restores; compares with the report; copies the files; migrates; then in one transaction deletes all sessions, captured development emails, verification/reset tokens and unconsumed invitations (nothing else); verifies storage and prints counts.
- **Keys:** the restic password, the BMW keyring and the whole `.env.production` belong in the owner's password manager. Losing the BMW keyring means reconnecting BMW; losing the restic password means the backups are unreadable.

### Operations status and the worker heartbeat (migration 0021)

- `operations_status`: one row per component (`worker`, `backup`), seeded by the migration; CHECKs bound the failure code (`^[a-z][a-z0-9_]{0,47}$`), the byte count (backup only) and the version (worker only). No RLS (no owner data); access by grants only: the web roles SELECT, nobody else. The worker writes its row only through `record_worker_heartbeat(text)` (SECURITY DEFINER with the `0019` hardening; EXECUTE only for the worker roles); the backup job writes as the migration owner.
- The worker records a heartbeat every 60 s (also in mock mode) and pings its Healthchecks check only when its loop ran within 5 minutes **and** the web's internal `/api/health` answers 200; nothing is sent when the URL is unset.
- Administration → Health shows "Last backup 14 Dec 03:10 · 41 MB", "Last backup failed 14 Dec 03:10" or "No backup yet", and "Running · seen 20 s ago", "Not seen since …" (after 5 minutes, danger colour) or "Not seen yet", with the worker's version; email shows "Resend". Administrators only (members get 404).

### Hosted BMW gate

- Both the web (`env.ts`) and the worker refuse personal BMW mode only under `APP_ENV=test`; development and production are allowed, still requiring `BMW_PROVIDER=personal`, every field and the exact, constant-time owner email match. The generated `.env.production` keeps `BMW_PROVIDER=mock` and `BMW_PERSONAL_ENABLED=false` until the owner reconnects BMW.
- **Re-authorization after the move works without SQL.** The transferred connection is disconnected; production has a new keyring (same version number, new key bytes) and the same owner email. An integration test (synthetic, mock transport) authorizes, ingests, disconnects under the development keyring, then re-authorizes the same link under the production keyring: the old ciphertext no longer decrypts, all five credential columns decrypt with the new keyring, the link is enabled again and the history is unchanged.

## Consequences

- The production gate of AGENTS.md is met for the owner alone once the runbook's checks pass; friends stay manual-only until M13.
- Restores are tested end to end in CI (the production stack smoke test) with a local restic repository; B2, Resend, Healthchecks, Let's Encrypt and the OVH server are unverified until the owner's first deploy.
- `mboard_dev` is frozen after the transfer; development continues on synthetic data.

## Amendment — 21 Dec 2026 (Milestone 12b)

- **Hosting (decision 1):** the OVHcloud VPS-1 was sold out when the owner ordered. Production runs on a **netcup VPS 500 G12.5** (2 vCore, 4 GB RAM, 64 GB SSD, x86_64, EU) with Ubuntu 24.04 and Docker Compose, €9.90 a month including VAT on a monthly contract. The first login is as `root` with the owner's SSH key; the runbook then creates the `owner` user and turns root login off. netcup's Server Control Panel provides the console and the rescue system. Nothing else in this ADR changes; the text above is kept as decided.
- **Go-live:** merged through PR #21 (`6afe89f`), tagged `v0.12.0`, live at `https://mboard.ee` since 21 Dec 2026. The owner verified the HTTPS certificate, the `www` redirect, Resend delivery (a password reset), restic backups to B2, a restore drill on the PC from a production backup, both Healthchecks checks, the iPhone home-screen app and the BMW re-authorization in production (REST snapshot and stream subscribed). Still open: live values after a real drive, and HSTS (planned from 24 Dec 2026).
- **Decision 11:** two-factor sign-in is built in M12b (ADR-027); email reminders, performance and pilot findings move to M12c.
- **Corrections in M12b:** `scripts/generate-production-env.sh` asks whether to redirect `www` (it always wrote `off`); `scripts/deploy.sh` pulls the new images before it switches `.env.version`, so a failed pull leaves the live version unchanged (it used to switch first).
