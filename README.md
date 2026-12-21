# MBoard — YOUR M. IN FOCUS.

Private, invite-only BMW ownership dashboard. Milestone 3 adds a deterministic BMW mock, an owner-only local personal CarData adapter, encrypted provider credentials, a separate ingestion worker, tenant-scoped telemetry history, and minimal Settings/Overview integration. Personal BMW access remains disabled by default; no live provider request, deployment, upload, or external email service is part of normal development or CI.

Milestones 0–11b are merged (M11b Guest links through PR #20). Milestone 12a — Go live for the owner (production images, `compose.production.yaml` with Caddy, encrypted restic backups to Backblaze B2, restore drills, the initial data transfer, the worker heartbeat, an app-wide nonce CSP and the runbook in [`docs/DEPLOYMENT.md`](docs/DEPLOYMENT.md)) is implemented on `feat/m12a-go-live` and awaits owner review; M12b (email reminders, two-factor sign-in, performance) is next. Start new development sessions with [`docs/HANDOFF.md`](docs/HANDOFF.md) and the current status in [`docs/PROGRESS.md`](docs/PROGRESS.md).

## Windows local startup

Prerequisites: Node.js 24.x, pnpm 12.23.0, and Docker Desktop with Docker Compose. PowerShell may block script shims, so the commands below use `pnpm.cmd`.

From the repository root:

```powershell
pnpm.cmd install --frozen-lockfile
pnpm.cmd db:setup
pnpm.cmd db:up
pnpm.cmd db:vehicle-model-preflight
pnpm.cmd db:migrate
pnpm.cmd dev
```

In a second terminal, run the long-lived worker after migration and worker-role provisioning:

```powershell
pnpm.cmd worker
```

`db:setup` creates ignored `.env.local` and `.env.test.local` files with independently generated auth/internal secrets. It refuses to overwrite or rotate either existing file. PostgreSQL 18.7 is pinned, binds only to `127.0.0.1:54329`, uses separate development and test databases/runtime roles, and persists development data in the named `mboard_postgres_data` volume. `db:up` waits for container health and migrations also check PostgreSQL readiness.

Open http://localhost:3000. Stop processes with Ctrl+C, then stop PostgreSQL without deleting its volume:

```powershell
pnpm.cmd db:down
```

Never add `-v` to the shutdown command unless you explicitly intend to destroy local database data.

Before `pnpm.cmd test:e2e`, stop the development server (Ctrl+C in its terminal): Next.js allows one `next dev` per project (`apps/web/.next/dev/lock`), so the isolated E2E server on port 3100 cannot start while it runs, and the two would compete for the same machine.

To free disk space, stop the development server and any Playwright run, then:

```powershell
pnpm.cmd clean
```

It removes only regenerable output — `apps/web/.next/`, `apps/web/test-results/` and `apps/web/playwright-report/` — and prints each folder and the space freed. It never touches `private/`, `.mboard-storage/`, `.env*` files, `node_modules/`, the Docker volume or any database, and it refuses symbolic links or junctions. Files held open by a running server cannot be removed on Windows; they are reported and the rest is cleaned. The next `pnpm.cmd dev`, `build` or E2E run recompiles from scratch and is slower once.

## Attachment storage

Attachments (PDF invoices and processed photos on service events, expenses and action items) are stored outside the database in a private directory set by the server-only `MBOARD_STORAGE_DIR`. Leave it unset in development to use the ignored `.mboard-storage/` directory in the repository; tests use their own temporary directories. It must be outside `public/` and `.next/`, is validated when the server starts, and is required (absolute) in production. `pnpm.cmd db:setup` writes it as a commented line and never overwrites existing environment files. The storage directory has **no backup until Milestone 12**.

```powershell
pnpm.cmd storage:verify   # read-only: rows with missing files, orphan files, size mismatches
```

`storage:verify` changes nothing and prints only counts and random storage keys. If you use Claude Code with an existing `.claude/settings.local.json`, merge the template's `Read(.mboard-storage/**)` and `Edit(.mboard-storage/**)` deny rules into it.

## Gallery photo places

Gallery photos show the town they were taken in, derived at upload from EXIF GPS against an offline place list; the coordinates are never stored, logged or sent anywhere (ADR-023). The list `packages/integrations/data/places-cities1000.tsv.gz` is generated, not hand-edited: `node --import tsx scripts/generate-place-names.ts` downloads GeoNames `cities1000` and rewrites it (see the script for the format).

Place names: GeoNames, geonames.org, CC BY 4.0. See `THIRD_PARTY_NOTICES.md`.

## One-off history import

`pnpm import:history` imports an owner's earlier service history (previous owners' jobs, the owner's jobs and costs, and their documents) once, from a JSON file described in [`docs/IMPORT_FORMAT.md`](docs/IMPORT_FORMAT.md). Keep the file and its documents in the ignored `private/` directory; never commit them. Create the vehicle's maintenance schedules first.

```powershell
# Dry run (default): validates the file, owner, vehicle, schedules, documents and
# idempotency state and prints the plan. Nothing is written.
pnpm.cmd import:history -- --file private/history-import.json --owner-email <your email>

# Import everything in one transaction (re-running later changes nothing).
pnpm.cmd import:history -- --file private/history-import.json --owner-email <your email> --apply
```

Add `--allow-unlinked` to import work whose catalogue schedule is missing without a schedule link (reported as a warning). The importer uses `.env.local`, the application database role and the owner's own data scope, and refuses `APP_ENV=production`. ADR-017 records the design.

## First administrator

The bootstrap command accepts the email and display name as arguments, but reads the password only from a temporary process environment variable. It refuses to create a second administrator and never prints the password.

```powershell
$securePassword = Read-Host "Administrator password (12+ characters)" -AsSecureString
$passwordPointer = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($securePassword)
try {
  $env:MBOARD_BOOTSTRAP_ADMIN_PASSWORD = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($passwordPointer)
  pnpm.cmd admin:bootstrap -- --email "owner@example.com" --name "Owner"
} finally {
  Remove-Item Env:MBOARD_BOOTSTRAP_ADMIN_PASSWORD -ErrorAction SilentlyContinue
  [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($passwordPointer)
}
```

Open the local mailbox URL printed by the command and follow the verification link. The development server is explicitly bound to `127.0.0.1`; capture mode also rejects non-loopback application/auth URLs, and production rejects capture mode. The Host check remains defense in depth rather than the network boundary. Mailbox and other secret-bearing pages send `no-store`, `no-referrer`, and `noindex` headers. Then sign in at http://localhost:3000/login.

## Invitations and local email

After signing in as an administrator:

1. Open **Settings → Administration**.
2. Enter the intended recipient email and issue the seven-day invitation.
3. Copy the secret link immediately; MBoard stores only its SHA-256 hash.
4. Open the link, register the exact invited email, then use `/dev/mailbox?recipient=invitee@example.com` locally to open the verification message.
5. Verify, sign in, add a vehicle, and enter a manual odometer reading.

Invitations are expiring, revocable, single-use, and guarded by an atomic reservation. New Better Auth users start with application access disabled. Final invitation consumption and access admission occur in one locked PostgreSQL transaction; expiry, revocation, email mismatch, or failed consumption leaves the account unable to sign in or resolve an application principal. A retry holding a valid reservation removes only the same email's unadmitted account before asking Better Auth to create it again. Public calls to Better Auth's signup endpoint are rejected server-side.

Password-reset messages use the same local capture. Production configuration rejects capture mode, non-HTTPS application URLs, and missing external email credentials. An external production delivery adapter is intentionally not implemented in Milestone 2, so production email remains fail-closed.

## Database commands

```powershell
pnpm.cmd db:up          # start localhost PostgreSQL; preserve the named volume
pnpm.cmd db:down        # stop containers; preserve the named volume
pnpm.cmd db:migrate     # apply committed migrations to development
pnpm.cmd db:vehicle-model-preflight # count-only guard before Milestone 3 migration
pnpm.cmd db:provision-worker # enable the least-privilege worker login after migration
pnpm.cmd db:seed        # optional isolated fictional demo tenant; no login credentials
pnpm.cmd db:generate    # generate a migration after an approved schema change
pnpm.cmd storage:verify # read-only attachment storage consistency report
```

Integration and E2E preparation resets only the exact local `mboard_test` database after verifying `APP_ENV=test`, matching migration/runtime endpoints, distinct roles, and the connected database identity. It never resets the development database or deletes the persistent volume. Playwright starts a new loopback-only server on `127.0.0.1:3100`, never reuses a process on the development port, and caps concurrency to the test pool.

## Verification

```powershell
pnpm.cmd install --frozen-lockfile
pnpm.cmd format:check
pnpm.cmd lint
pnpm.cmd typecheck
pnpm.cmd test:unit
pnpm.cmd test:integration
pnpm.cmd build
pnpm.cmd exec playwright install chromium
pnpm.cmd test:e2e
git diff --check
```

E2E review screenshots (`apps/web/test-results/review-*.png`) are written only on request:

```powershell
$env:MBOARD_REVIEW_SCREENSHOTS = "1"
pnpm.cmd test:e2e
Remove-Item Env:MBOARD_REVIEW_SCREENSHOTS
```

To use installed Chrome on Windows:

```powershell
$env:PLAYWRIGHT_CHANNEL = "chrome"
pnpm.cmd test:e2e
Remove-Item Env:PLAYWRIGHT_CHANNEL
```

## Architecture and boundaries

- `apps/web`: authenticated Next.js UI, Better Auth, and versioned `/api/v1` route handlers.
- `apps/worker`: separate long-lived worker for sync claims, token refresh coordination, REST snapshots, MQTT sessions, retention, and deterministic mock ingestion.
- `packages/domain`: shared contracts and business boundaries.
- `packages/db`: Drizzle schema/migrations, tenant-scoped repositories, PostgreSQL RLS context, and integration tests.
- `packages/integrations`: provider interfaces, deterministic mock, personal REST/MQTT adapters, descriptor registry, and credential encryption.

Every domain operation derives `ownerId` from the trusted server session. Repositories use owner predicates, composite `(owner_id, vehicle_id)` foreign keys, and transaction-local forced RLS policies. Administrator role permits invitation administration only; it does not broaden vehicle access.

## BMW modes

`BMW_PROVIDER=mock` and `BMW_PERSONAL_ENABLED=false` are the safe defaults. A mock connection can be created from Settings → BMW CarData and the worker produces deterministic synthetic measurements. Mock values are visibly labelled and never presented as observed BMW data.

Personal mode is a local-development-only, exact-owner-email gate. It requires all server-only values documented in `.env.example`, a 32-byte versioned AES key, the reviewed owner action, and a separately running worker. Generate secrets locally, never print or commit them, run the count-only model preflight before migration, and provision the worker login only after migration. Existing installations must add the new worker variables manually because `db:setup` deliberately refuses to overwrite environment files.

MBoard never asks for a BMW password. The browser receives only the device user code and approved BMW verification URL; device codes, refresh/access/ID tokens, client ID, and streaming username remain server-side encrypted. The owner completed one controlled local authorization, REST/MQTT drive, automatic refresh/resubscription, graceful shutdown, and local-disconnect acceptance; exact evidence and unverified cases are recorded in `docs/BMW_INTEGRATION.md`. This is not production or hosted-friend authorization. Hosted friend connections remain prohibited pending BMW/legal approval.

See `docs/API.md`, `docs/BMW_INTEGRATION.md`, `docs/adr/ADR-013-bmw-cardata-boundaries.md`, and `docs/PROGRESS.md` for contracts, activation steps, decisions, actual checks, and known limitations. `private/` remains excluded and was not used.
