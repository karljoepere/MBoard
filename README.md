# MBoard — YOUR M. IN FOCUS.

Private, invite-only BMW ownership dashboard. Milestone 2 adds local PostgreSQL, Better Auth identity, invitation-gated registration, forced tenant isolation, manual multi-vehicle garage management, and manual odometer history. BMW remains mock-only and disabled; no owner records, live telemetry, uploads, deployment, or external email service are used.

## Windows local startup

Prerequisites: Node.js 24.x, pnpm 12.23.0, and Docker Desktop with Docker Compose. PowerShell may block script shims, so the commands below use `pnpm.cmd`.

From the repository root:

```powershell
pnpm.cmd install --frozen-lockfile
pnpm.cmd db:setup
pnpm.cmd db:up
pnpm.cmd db:migrate
pnpm.cmd dev
```

`db:setup` creates ignored `.env.local` and `.env.test.local` files with independently generated auth/internal secrets. It refuses to overwrite or rotate either existing file. PostgreSQL 18.7 is pinned, binds only to `127.0.0.1:54329`, uses separate development and test databases/runtime roles, and persists development data in the named `mboard_postgres_data` volume. `db:up` waits for container health and migrations also check PostgreSQL readiness.

Open http://localhost:3000. Stop processes with Ctrl+C, then stop PostgreSQL without deleting its volume:

```powershell
pnpm.cmd db:down
```

Never add `-v` to the shutdown command unless you explicitly intend to destroy local database data.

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

1. Open **Settings → Invitations**.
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
pnpm.cmd db:seed        # optional isolated fictional demo tenant; no login credentials
pnpm.cmd db:generate    # generate a migration after an approved schema change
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

To use installed Chrome on Windows:

```powershell
$env:PLAYWRIGHT_CHANNEL = "chrome"
pnpm.cmd test:e2e
Remove-Item Env:PLAYWRIGHT_CHANNEL
```

## Architecture and boundaries

- `apps/web`: authenticated Next.js UI, Better Auth, and versioned `/api/v1` route handlers.
- `apps/worker`: separate long-lived worker boundary; BMW behavior remains disabled in this milestone.
- `packages/domain`: shared contracts and business boundaries.
- `packages/db`: Drizzle schema/migrations, tenant-scoped repositories, PostgreSQL RLS context, and integration tests.
- `packages/integrations`: isolated fictional Overview fixture retained for unit tests; never served to authenticated real-user pages.

Every domain operation derives `ownerId` from the trusted server session. Repositories use owner predicates, composite `(owner_id, vehicle_id)` foreign keys, and transaction-local forced RLS policies. Administrator role permits invitation administration only; it does not broaden vehicle access.

See `docs/API.md`, `docs/adr/ADR-011-identity-database.md`, `docs/adr/ADR-012-milestone-2-security-consistency-review.md`, and `docs/PROGRESS.md` for contracts, decisions, actual checks, and known limitations. `private/` remains excluded and was not used.
