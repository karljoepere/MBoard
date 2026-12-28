# MBoard continuation handoff

This is the current entry point for Claude web, Claude Code, ChatGPT reviewers, and future implementation agents. It summarizes verified repository state and points to authoritative specifications without replacing them. Always verify Git and runtime state locally; no planning conversation automatically carries into another tool or session.

## A. Project overview

MBoard is a private, invite-only BMW ownership dashboard. It is owner-first but architected for roughly 5–10 invited users with strict tenant isolation. Manual vehicle and ownership tracking is a first-class mode; BMW CarData is an optional source, not a prerequisite or the domain model.

The approved MVP covers the eleven routes and milestone sequence in `docs/PROJECT_SPEC.md` and `docs/ROADMAP.md`. Later ideas such as a native app, broader commercialization, connected friends, and public deployment remain future work behind explicit product, provider, legal, privacy, and operational gates. A visible mockup element is not approved functionality unless the text specifications support it.

## B. Current verified development status

| Milestone | Status | Reviewed baseline |
|---|---|---|
| M0 — planning/specifications | Approved | Initial handoff history begins at `c36f414` |
| M1 — bootstrap | Approved, CI passed, merged through [PR #1](https://github.com/karljoepere/MBoard/pull/1) | `e469990` |
| M2 — identity, database, tenant isolation | Approved, CI/manual verification passed, merged through [PR #2](https://github.com/karljoepere/MBoard/pull/2) | `047d225` |
| M3 — BMW CarData | Approved after reviews, owner-only live acceptance, final corrections and CI; merged through [PR #3](https://github.com/karljoepere/MBoard/pull/3) | Feature `0e769692aca698c8be1c7e9caebd8f99ee5d83b5`; merged `main` `d66018e64f3efce23c2351f80f38da7a3c6d8294` |
| Handoff/safeguards | Claude Code continuation docs and local safeguards merged through [PR #4](https://github.com/karljoepere/MBoard/pull/4) | `333b8392b0a7a193ae78b43ecc0c9c601f26f87a` |
| M4 — Overview | Approved and merged through [PR #5](https://github.com/karljoepere/MBoard/pull/5); line-ending normalization chore merged through [PR #6](https://github.com/karljoepere/MBoard/pull/6) | `710e2db7634fc630bf4737fc342531d9626305ae` |
| M5a — Maintenance & History core | Approved and merged through [PR #7](https://github.com/karljoepere/MBoard/pull/7) (feature `2bd1c45`, review corrections `9b2ca85`, layout polish `f628ea2`) | `4e80c18e9bb8ec064a712fede7765006b9157713` |
| M5b — private file storage and attachments | Approved and merged through [PR #8](https://github.com/karljoepere/MBoard/pull/8) (feature `f1f4b99`, sign-in form follow-up `b20bbf8`) | `d5c0fcbfef4ea669dcecd0d1aa751ac95de2bb02` |
| M5c — history provenance, precision and one-off import | Approved and merged through [PR #9](https://github.com/karljoepere/MBoard/pull/9) (feature `9ea6a2d`) | `9bd7a28965f21a6664abeac966d6f1451df626b5` |
| M5d — UI polish (History, Maintenance action items, Overview order, My Garage) | Approved and merged through [PR #10](https://github.com/karljoepere/MBoard/pull/10) (feature `fc327cd`) | `c827c6f80fe03a1ee285f7c4d4fed2ada7776edf` |
| M6 — Wheels & Tires | Approved and merged through [PR #11](https://github.com/karljoepere/MBoard/pull/11) | `3b15d55` |
| Chore — test infrastructure (E2E stability, `pnpm clean`) | Approved and merged through [PR #12](https://github.com/karljoepere/MBoard/pull/12) | `9971a71` |
| M7 — Fuel | Approved and merged through [PR #13](https://github.com/karljoepere/MBoard/pull/13) (feature `fb793df`, follow-ups `baa4808`, time limits `04a3997`) | `80d82d4` |
| M8 — Expenses | Approved and merged through [PR #14](https://github.com/karljoepere/MBoard/pull/14) (feature `a571824`, card fixes `1e1f16c`, `aa48477`) | `8d6e88d` |
| M9 — Modifications | Approved and merged through [PR #15](https://github.com/karljoepere/MBoard/pull/15) (feature `321fb94`, owner UI follow-up `c651f0e`, handoff `c42ff17`); migration `0015` applied to `mboard_dev` by the owner | `ff0d653` |
| M10a — Factory Specification and BMW vehicle image | Merged through [PR #16](https://github.com/karljoepere/MBoard/pull/16) (feature, hero sizing/position follow-ups, CI test fixes); applying migration `0016` to `mboard_dev` is the owner's step (not verified by the agent) | Current `main` `6ba13b1` |
| M10b — Gallery (photos and albums) | Merged through [PR #17](https://github.com/karljoepere/MBoard/pull/17); the owner applied `0017` to `mboard_dev`; applying `0018` is the owner's step (not verified by the agent) | Current `main` `962d44d` |
| Chore — faster CI E2E | Merged through [PR #18](https://github.com/karljoepere/MBoard/pull/18): CI runs E2E against the production build (E2E step 21.3 → 5.5 min) | `74fed47` |
| M11a — Settings | Merged through [PR #19](https://github.com/karljoepere/MBoard/pull/19) (feature `4460ea0`, owner follow-up `ff4d58b`, CI layout fix `6dd80cb`); the owner applied `0019` to `mboard_dev` | Current `main` `6baede6` |
| M11b — Guest links | Merged through [PR #20](https://github.com/karljoepere/MBoard/pull/20) (feature `7aa3711`, owner follow-up `0ef1a3c`); the owner applied `0020` to `mboard_dev` | `main` `c5f675d` |
| M12a — Go live for the owner | Merged through [PR #21](https://github.com/karljoepere/MBoard/pull/21) (feature `39ed507`), tagged `v0.12.0`, live at `https://mboard.ee` since 21 Dec 2026 on a netcup VPS 500 G12.5 (ADR-026 amendment); applying `0021` to `mboard_dev` is the owner's step (not verified by the agent) | `main` `6afe89f` |
| M12b — Two-factor sign-in | Merged through [PR #22](https://github.com/karljoepere/MBoard/pull/22) (feature `c59c986`, follow-up `89e1e8d`), tagged `v0.13.0` and live; the owner applied `0022` to `mboard_dev` | `main` `5c52754` |
| M12c — Polish, help and performance | Merged through [PR #23](https://github.com/karljoepere/MBoard/pull/23) (feature `17a28c6`, follow-up `4716d66`), tagged `v0.14.0` and live; no migration | `main` `be661c5` |
| M12d — Email reminders | Merged through [PR #24](https://github.com/karljoepere/MBoard/pull/24) (feature `c5e7021`), tagged `v0.15.0` and live | `main` `d19fe3b` |
| M12e — Backups, restore and deploy fixes | Merged through [PR #25](https://github.com/karljoepere/MBoard/pull/25) (feature `1ae8586`, follow-up `0e672cb`), tagged `v0.16.0` and live; no migration | `main` `58d9bb9` |
| M12f — BMW reliability and alarms | Merged through [PR #26](https://github.com/karljoepere/MBoard/pull/26) (feature `c28c921`, follow-up `8691b35`), tagged `v0.17.0` and live; applying `0024` to `mboard_dev` is the owner's step (not verified by the agent) | `main` `8801f3a` |
| M12g — Sign-in and web security | Implemented on `feat/m12g-auth-security` from `8801f3a`; migration `0025` awaits review and isn't applied to `mboard_dev`; nothing deployed or tagged | Branch `feat/m12g-auth-security` |

M1 provides the shell, navigation, responsive design foundation, fictional bootstrap provider, and tooling. M2 provides invite-only identity, admission, sessions, local email capture, owner-scoped vehicles/manual odometer, RLS, database roles, and guarded tests. M3 provides deterministic BMW mock mode, the disabled-by-default owner-only personal adapter, encrypted credentials, REST/MQTT ingestion, coordination, canonical BMW odometer history, and minimal Settings/Overview integration.

All eleven routes exist. Overview (M4), the Maintenance and History core (M5a), private attachments (M5b), history provenance and the one-off import (M5c) the UI polish (M5d), Wheels & Tires (M6), the Fuel log (M7), the Expenses page (M8) Modifications (M9) and the Factory Specification with the BMW vehicle image (M10a) are complete and merged; M10b adds the Gallery (photos and albums, pending review). Mileage statistics, track days, factory details, gallery storage, sharing, notifications, exports, PWA hardening, deployment, and friends beta are not complete merely because their routes or specifications exist.

The successful M3 GitHub Actions run is [46151222176](https://github.com/karljoepere/MBoard/actions/runs/46151222176).

At transition, the owner reported the personal BMW connection disconnected, the web and worker processes stopped, and Docker/PostgreSQL available. Process state is ephemeral; every future local session must verify it before acting.

## C. Architecture and repository map

MBoard is a modular monolith with one web process, one long-lived worker, PostgreSQL, and shared TypeScript packages:

- `apps/web`: Next.js 16.4.6 App Router UI, Better Auth 1.7.32, server services, authenticated pages, `/api/auth`, and versioned `/api/v1` routes. UI components are in `apps/web/components`; server boundaries are under `apps/web/lib/server`; Playwright tests are in `apps/web/e2e`.
- `apps/worker`: sync claiming, retention, token refresh coordination, REST snapshots, MQTT sessions/reconnect, ingestion, and sanitized lifecycle logging. Provider I/O is not worker-only: device authorization start, token polling, PRIMARY mapping and container inspection/creation run server-side in owner-scoped web routes. The browser never calls BMW or opens provider sessions.
- `packages/domain`: Zod-backed contracts and server-only vehicle/BMW use cases independent of Next.js.
- `packages/db`: Drizzle ORM 0.45.4 schema, migrations, scoped repositories, RLS context, claims/leases/fencing, CLI commands, and real-PostgreSQL integration tests.
- `packages/integrations`: BMW provider interface, deterministic mock, strict personal REST/MQTT adapters, descriptor registry, normalization, and AES-256-GCM credential envelopes.
- `infra`: local PostgreSQL/Compose foundation; deployment/Caddy/backup work remains later scope.
- `.github/workflows/ci.yml`: frozen install, generated isolated configuration, PostgreSQL, migrations, format, lint, typecheck, unit/integration, production build, E2E against that build, and diff checks.

Direct versions are pinned in tracked manifests and the lockfile. The established core includes Node 24.x (`>=24 <25`), pnpm 12.23.0, React 19.3.1, TypeScript 6.0.3, Tailwind 4.3.5, Zod 4.6.7, PostgreSQL 18.7, node-postgres 8.23.1, MQTT.js 5.16.1, Vitest 5.1.2, and Playwright 1.65.1. Do not silently upgrade or substitute them.

Server services derive `ownerId` from the authenticated principal. Repositories combine explicit owner predicates, composite tenant keys, transaction-local RLS context, and scoped worker privileges. The migration owner is never an application runtime. Database claims, generation leases, token-version compare-and-swap, and connection-first locking coordinate work without Redis.

Migrations `0000` through `0012` in `packages/db/migrations` are applied history (see `docs/PROGRESS.md` for development application status); M6 added forward migration `0013_m6_wheels_tires`, applied to `mboard_dev` with owner approval on 2026-12-01. M7 added forward migration `0014_m7_fuel_log`, applied to `mboard_dev` with owner approval on 2026-12-05 (`pnpm db:migrate`). Generate only a new forward migration for an approved schema change; never edit an applied migration. `docs/ARCHITECTURE.md`, `docs/DATABASE_SCHEMA.md`, `docs/API.md`, and ADR-010 through ADR-014 provide the detailed boundary decisions.

## D. Local development environment

The owner's current Windows checkout is `C:\Users\karlj\Desktop\Projektid\MBoard`; other machines should use their own clone path. PowerShell examples use `.cmd` shims because script execution policy may block `.ps1` shims.

Prerequisites: Node 24.x, pnpm 12.23.0, Docker Desktop/Compose, and PostgreSQL through the tracked Compose setup. PostgreSQL binds only to loopback port 54329 and uses a named persistent development volume. Development and test databases, migration owners, web runtime roles, and worker roles are distinct. Worker logins are provisioned explicitly and remain least privilege.

Initial setup and normal startup:

```powershell
pnpm.cmd install --frozen-lockfile
pnpm.cmd db:setup
pnpm.cmd db:up
pnpm.cmd db:vehicle-model-preflight
pnpm.cmd db:migrate
pnpm.cmd db:provision-worker
pnpm.cmd db:verify-worker
pnpm.cmd dev
```

Attachments (M5b) are stored outside the database in the server-only `MBOARD_STORAGE_DIR`. When it is unset, development uses the ignored `<repository>/.mboard-storage/` and tests use temporary directories (Playwright uses a per-run directory removed at teardown); production requires an explicit absolute path outside `public/` and `.next/`. The directory is validated when the server starts. It has no backup until M12, so do not treat stored files as backed up. `pnpm.cmd storage:verify` is a read-only report of attachment rows with missing files, orphan files (for example after a crash between file write and commit), size mismatches and interrupted writes; it prints counts and random storage keys only and changes nothing. Add `Read(.mboard-storage/**)` and `Edit(.mboard-storage/**)` to an existing local Claude Code settings file (the tracked template has them).

Start `pnpm.cmd worker` in a separate terminal only when the approved task requires it and the configured provider mode is understood. Stop web/worker with Ctrl+C. `pnpm.cmd db:down` stops PostgreSQL without deleting its named volume. Never add `-v` or reset `mboard_dev` during ordinary work.

The web server binds to `127.0.0.1:3000` and is opened at the exactly configured application origin, normally `http://localhost:3000`. Custom mutations require that exact Origin; do not casually alternate hostnames. Playwright starts a separate fresh server on `127.0.0.1:3100`.

Supported root scripts are defined in `package.json`: `dev`, `worker`, `build`, `format`, `format:check`, `lint`, `typecheck`, `test:unit`, `test:integration`, `test:e2e`, `db:setup`, `db:up`, `db:down`, `db:migrate`, `db:generate`, `db:seed`, `db:vehicle-model-preflight`, `db:provision-worker`, `db:verify-worker`, `local:provision-worker-env`, `worker:smoke-local`, `admin:bootstrap`, `storage:verify`, `clean` (removes only the allowlisted regenerable web build/test output; see README), and `import:history` (M5c owner-run history import; dry run by default, see `docs/IMPORT_FORMAT.md`).

`test:integration` and `test:e2e` may reset only the guarded `mboard_test` database after validating test environment, endpoint, role, and connected-database identity. They must never target development or remove the persistent volume. Environment values, passwords, keys, BMW identifiers, and owner data must not be reproduced in documentation or command output.

## E. BMW CarData implementation

`BMW_PROVIDER=mock` and `BMW_PERSONAL_ENABLED=false` are the safe defaults. Mock mode is deterministic, visually labelled, isolated from personal measurements, and used by development/CI. Personal mode is restricted to local development, explicit enablement, complete server-only configuration, and an exact allowed-owner-email check; administrator status is not a bypass.

The implemented personal flow uses PKCE device authorization without collecting a BMW password, maps the confirmed PRIMARY vehicle, lists containers, retrieves each active candidate's detail, validates identity/state/descriptors, and reuses a compatible container. Container creation requires explicit owner approval. Durable request budgeting covers REST calls. Pre-dispatch intent, claims, uncertainty markers, and reconciliation prevent an uncertain POST from being repeated blindly.

The worker performs strict REST snapshots and MQTT 5 TLS subscription/reconnect. Automatic rotating refresh tokens are stored with token-version fencing. Stream leases, REST job claims, generation checks, database-clock fences, bounded retries, and connection-first locking prevent stale work from restoring disconnected state. Provider values are normalized with source measurement, envelope, and receipt/arrival times kept distinct. Cross-transport identity deduplicates equivalent REST/MQTT measurements without conflating genuine same-time conflicts.

Credentials are versioned AES-256-GCM envelopes with random nonces and owner/connection/credential-kind AAD; keys stay outside PostgreSQL. Only allowlisted normalized evidence is retained. Availability distinguishes missing/unavailable from zero, latest projections are monotonic, and canonical BMW-provenance odometer readings remain separate from manual readings. Disconnect clears local credentials/leases, cancels work, and disables live access while preserving normalized telemetry and odometer history. It is not remote BMW authorization revocation; no verified personal revocation endpoint is implemented.

The seven verified descriptors allowed in live container requests are:

1. `vehicle.vehicle.travelledDistance`
2. `vehicle.drivetrain.fuelSystem.remainingFuel`
3. `vehicle.drivetrain.fuelSystem.level`
4. `vehicle.drivetrain.lastRemainingRange`
5. `vehicle.electricalSystem.battery.voltage`
6. `vehicle.electricalSystem.battery.stateOfCharge`
7. `vehicle.status.serviceDistance.next`

Four additional registry candidates are typed/persisted if received but are not requested live until authoritative support is verified:

1. `vehicle.electricalSystem.battery.serviceDemand.replace`
2. `vehicle.status.conditionBasedServices`
3. `vehicle.vehicle.averageWeeklyDistanceShortTerm`
4. `vehicle.vehicle.averageWeeklyDistanceLongTerm`

Operational logs expose bounded refresh/subscription/ingestion outcomes only, without tokens, VINs, account/container/connection identifiers, payloads, or unfiltered exceptions. `docs/BMW_INTEGRATION.md` and ADR-013 are authoritative for protocol and rollout boundaries.

## F. Actual M3 acceptance evidence

On 2026-11-28 the owner explicitly performed a controlled local personal-mode acceptance. Device authorization/token acquisition, PRIMARY mapping, list/detail inspection, compatible active-container reuse with creation unchecked, linking, initial REST ingestion, UI display, MQTT connection/subscription, and real-drive ingestion succeeded.

Sanitized tracked evidence records REST odometer 83,972 km, remaining fuel 15 L, remaining range 119 km, and stale 12.26 V battery voltage, with unavailable percentages remaining unknown. After the drive, MQTT provided odometer 83,978 km, fuel 13 L, range 101 km, and latest measurement 2026-11-28 12:09:31 UTC. MQTT provenance appeared on updated fields; the older REST battery value/time and last REST synchronization remained unchanged.

Automatic refresh advanced token version 2 to 3 and MQTT resubscribed without an observed worker error. The worker then stopped gracefully. Local disconnect set disconnected/stopped state, disabled live access, cleared access/ID/refresh credential columns and the lease, and retained 12 telemetry samples plus the canonical BMW odometer reading.

This did not live-verify a separate drive after refresh, remote BMW revocation, before/after telemetry row counts, or disconnect during active ingestion. Concurrent disconnect cases are covered by guarded PostgreSQL tests, not a live provider race. Nothing here authorizes production or hosted multi-user personal BMW use.

## G. Verification baseline

Final M3 local verification reported:

- 90 unit tests passed.
- 36 guarded PostgreSQL integration tests passed.
- 25 Playwright tests passed and one desktop-only case was intentionally skipped.
- 151 tests passed in total, excluding the expected skip.
- Frozen installation/lockfile policy, Prettier, zero-warning ESLint, strict workspace typecheck, fresh and upgrade migration verification, production build, isolated mock-worker smoke, diff checks, and credential/private-path audits passed.

These are implementer-reported local results. The live BMW results above are owner-observed. Independent reviews were completed separately. GitHub Actions run 46151222176 passed the merged M3 change.

Known resolved environment issues are preserved in `docs/PROGRESS.md`: Node 24 sandbox launches sometimes failed with `uv_os_get_passwd ENOMEM`; isolated reruns outside that sandbox passed. Next.js permits only one development lock for the project, so E2E required stopping the existing dev server before the isolated server could start. A React Strict Mode E2E mock race and an RLS seed-context omission were fixed before the final complete passing runs.

## H. Remaining non-blocking technical observations

- `SessionManager` could additionally harden handling of rejected client promises, beyond normal API error responses.
- Database concurrency tests execute parallel operations with bounded timeouts but do not deterministically force every possible PostgreSQL lock interleaving.
- Container response parsing is intentionally strict; monitor future official provider compatibility rather than relaxing it speculatively.
- Confirm BMW's treatment of `DELETED` containers when applying provider container-count limits before changing current behavior.

These observations do not reopen M3. Personal BMW production/friend use, remote revocation, provider/legal authorization, backup/key recovery, and failure-path drills remain gated.

## I. Product and design continuity

The approved navigation is Overview; Maintenance; History; Wheels & Tires; Fuel (labelled "Fuel & Consumption" before M7; route `/fuel-consumption`); Statistics & Expenses; Modifications; Track Days; Factory Specification; Gallery; Settings. Desktop uses the sidebar. Mobile keeps Overview, Maintenance, quick-add, History, and More. The design remains dark-first, responsive, accessible, and MBoard-branded.

Mockups under `design/mockups` are visual references, not data or definitive functional contracts. Text specifications and documented corrections take precedence. Canonical events, expenses, files, and records must be reused across views rather than copied. Unknown, estimated, approximate, and observed states remain visibly distinct.

Reference map:

- `docs/PROJECT_SPEC.md`: goals, approved navigation, MVP and data-quality rules.
- `docs/UI_SPECIFICATION.md`: page-level behavior and mockup corrections.
- `docs/DESIGN_SYSTEM.md`: responsive visual/accessibility system.
- `docs/BUSINESS_LOGIC.md`: canonical calculations and business rules.
- `docs/WORKFLOWS.md`: user interaction flows.
- `docs/ROADMAP.md`: milestone boundaries and sequencing.
- `docs/SECURITY.md`: tenant, auth, privacy, provider, and deployment boundaries.
- `docs/adr/ADR-010` through `ADR-019`: implemented architecture decisions (ADR-015: maintenance and history model; ADR-016: file storage and attachments; ADR-017: history provenance, precision, ownership and the one-off import; ADR-018: wheels, tire sets, usage periods, distance states and the Overview primary cards; ADR-019: the fuel log, stations and refuel-owned expenses).
- `docs/IMPORT_FORMAT.md`: the history import file format (version 1) with a synthetic example.

## J. Milestone 4 — Overview

M4 was approved and merged through PR #5 (see `docs/PROGRESS.md`, UI_SPECIFICATION §01 and ADR-014). It adds a typed domain `OverviewService`/`OverviewReadPort`, a db `OverviewReadRepository`, per-field telemetry states, connection health with PostgreSQL-time lease evaluation, disconnected history, three primary metrics with reported/estimated fuel percentage, a secondary battery section, odometer-only manual vehicles, a working "Record odometer" quick action, visibility-gated refresh, and a shared Europe/Tallinn formatter. No migration or dependency was added. Personal-mode health and history are synthetic-tested only; no live BMW request was made.

The original live-test observations that shaped M4 are retained for reference:

- Correct the subtitle that references manual measurements while personal BMW data is active.
- Present timestamps as human-readable Europe/Tallinn local times.
- Keep connection status, last successful REST synchronization, and actual vehicle-measurement freshness separate.
- Decide an authenticated automatic UI-refresh strategy.
- Define field-specific freshness rather than one generic stale threshold.
- Consider a clearly labelled estimated fuel percentage derived from a known tank capacity; never label it BMW-reported.
- Decide whether disconnected mode shows last-known telemetry with historical provenance and a clear warning.
- Preserve a usable manual odometer workflow.
- Review the existing garage layout.
- Show maintenance, active tire, action-item, and recent-event sections only where current canonical data supports them; otherwise use honest unavailable/empty states.

The owner must resolve product presentation, refresh cadence, per-field thresholds, tank-capacity source/override, disconnected-history behavior, and which partial sections belong in M4. Do not implement later milestone storage merely to fill Overview cards, and do not fabricate statistics.

## J2. Milestone 5a — Maintenance & History core

M5a was approved and merged through PR #7 (baseline `4e80c18`). It adds forward migration `0010_m5a_maintenance_history` (six owner-scoped, forced-RLS tables; web grants only, worker none), the pure due-status domain (`packages/domain/src/maintenance.ts`), `MaintenanceService` and `MaintenanceRepository`, vehicle-scoped `/api/v1` routes, the Maintenance and History pages, Overview sections, three enabled quick actions and the server-enforced VIN policy. Read ADR-015 for the model and `docs/PROGRESS.md` for the verification record, the development-schema check and the `mboard_dev` migration status. No attachments, uploads, import, CBS UI, reminders, tires, fuel or statistics work is included, and no maintenance data is seeded for any user.

## J3. Milestone 5b — Private file storage and attachments

M5b was approved and merged through PR #8 (baseline `d5c0fcb`). It adds `sharp@0.35.5` (the only new dependency) and forward migration `0011_m5b_attachments`: `attachments` plus three link tables with owner+vehicle composite FKs, forced RLS, web SELECT/INSERT/DELETE grants and no worker grant. It also adds the `FileStorage` port with a local private-directory implementation (`MBOARD_STORAGE_DIR`), magic-byte PDF/JPEG/PNG/WebP uploads up to 20 MB, Sharp metadata stripping and WebP re-encoding, the transactional 250 MB per-owner quota, `/api/v1` upload/link/unlink/list/download routes with hardened headers, last-link and record-deletion file cleanup with confirmation, the History and Maintenance attachments sections, the "Add invoice" notice, `pnpm storage:verify` and the hydration-ready E2E sign-in. Read ADR-016 for the model and `docs/PROGRESS.md` for the verification record and the `mboard_dev` migration status. No import, Documents list, gallery or live BMW activity is included.

## J4. Milestone 5c — History provenance, precision and one-off import

M5c was approved and merged through PR #9 (baseline `9bd7a28`), implemented per the owner-approved prompt (decisions D1–D11). Forward migration `0012_m5c_history_provenance` adds event ownership scope, earliest/latest dates, odometer and amount precision, coverage and provenance (`source`, `source_reference`) to `service_events` and `expenses`. The constant `expenses.event_ownership_scope` and composite FK `expenses_owner_event_scope_fk` keep expenses off previous-owner work in both directions. The domain and API add the fields: POST keeps the M5a body valid with defaults, PATCH requires the new editable fields, provenance is never client-supplied, and `409 previous_owner_costs` is returned. Due status uses the earliest date and marks approximate anchors with "≈". History shows previous owners' jobs in a collapsed, keyboard-operable "Previous owners · N known jobs" section outside the timeline, filters and costs, with ranges, ≈ markers, coverage labels and a source line. Forms add a collapsed "More details" area. The owner-run `pnpm import:history` CLI is dry run by default; `--apply` imports in one transaction through the same services on the application role, with UUIDv5 idempotency, SHA-256-verified documents through `AttachmentService` and file cleanup on failure. Read ADR-017 and `docs/IMPORT_FORMAT.md`, and `docs/PROGRESS.md` for the verification record and the `mboard_dev` migration status. The owner's real import file and invoices in `private/` were never read; the owner runs the real dry run and import personally after review.

## J5. Milestone 5d — UI polish

M5d was approved and merged through PR #10 (baseline `c827c6f`). It adds no migration and no dependency. History gains equal-height list/detail panes that fill the viewport from 1024 px and scroll independently, 20-entry keyset pagination with "Show more" through the new read-only `GET /api/v1/vehicles/{vehicleId}/history` (cursor = opaque sort key; costs, count and version always over the full filtered set), sticky year headings, performer-led event rows, two-line titles and deep links beyond the loaded list. Maintenance shows Issues and Tasks as separate lists (columns from 1024 px, a switch below) sorted priority → deadline → newest, with compact rows that expand in place and AA-contrast `priority-*` badge tokens, also used on Overview. The Overview secondary order is Maintenance, Open action items, Recent history, 12 V battery. My Garage lists vehicles first and opens "Add vehicle" inline. Owner-approved follow-ups add a test-only sign-in rate-limit override (`MBOARD_TEST_SIGN_IN_RATE_LIMIT_MAX`, APP_ENV=test only), the AA-safe `danger`/`danger-strong` red split, a global pointer cursor for enabled buttons, the logo link to Overview and the seven-day measurement-age rule with `<time>` tooltips. See UI_SPECIFICATION §01–§03 and §11, DESIGN_SYSTEM, API, DECISIONS (M5d) and `docs/PROGRESS.md`.

## J6. Milestone 6 — Wheels & Tires

M6 is implemented on `feat/m6-wheels-tires` (from `c827c6f`) and awaits owner review. Owner-approved model (1 Dec 2026, ADR-018): wheels and tires are separate records and distance follows the tire set. Forward migration `0013_m6_wheels_tires` adds `wheel_sets`, `tire_sets`, `tire_usage_periods` (wheel snapshot, exact/month dates, exact/approximate km, one open period per vehicle) and `tire_set_attachments` with forced RLS, web grants and no worker grant, plus `expenses.tire_set_id`. The domain adds `tires.ts` (distance states, placement, nearest reading) and `TireService`; `TireRepository` serializes a vehicle's tire mutations with an advisory lock (no exclusion constraint; `btree_gist` is not installed). The web app adds the Wheels & Tires page, switch/change-wheels/tire-set/wheel/period dialogs, the Tire switch quick action, the expense form's Tire set, and the Overview primary cards Odometer, Fuel (with range) and Current tire setup without " · " separators. No dependency was added. The owner enters the real tire sets by hand; nothing owner-specific is seeded or used in tests. See UI_SPECIFICATION §04, BUSINESS_LOGIC (Tires), WORKFLOWS, API, DATABASE_SCHEMA, DESIGN_SYSTEM, TESTING, DECISIONS (M6) and `docs/PROGRESS.md`.

## J7. Milestone 7 — Fuel

M7 is committed as `fb793df` ("feat: M7 fuel log", pushed on `feat/m7-fuel-log` from `9971a71`); the owner's UI-test follow-ups (empty state without its own button, single chart spanning the card, aligned side-by-side charts, "Fuel" removed from the generic expense picker and, unless standalone fuel expenses exist, from History's category filter) follow as "fix: M7 follow-ups". Migration `0014` is applied to `mboard_dev` (2026-12-05). Merged through PR #13 (`80d82d4`). The owner reduced the scope on 5 Dec 2026 to a simple manual fuel log with spending statistics (ADR-019): no fuel prices, chain logos, BMW refuel candidates, consumption, odometer/full-tank fields, receipts or Overview fuel card. Forward migration `0014_m7_fuel_log` adds owner-level `fuel_stations` and `refuels`; each refuel owns exactly one fuel expense, enforced by a constant-category composite FK, and the generic expense routes refuse to change it (`409 refuel_owned`). The maintenance repository's expense listing hides refuel expenses, so History, Overview Recent history and Maintenance never show them; Milestone 8 must read them through the fuel repository when totalling costs. The domain adds `fuel.ts` and `FuelService`; `FuelRepository` writes refuel, expense and implicit station in one transaction. The web app adds the Fuel page at `/fuel-consumption` (page title and navigation label "Fuel"), the Add/Edit refuel dialog, Manage stations, and the enabled "Add refuel" quick action. Recharts `3.11.3` was added to `apps/web` (exact pin). Local E2E needs `PLAYWRIGHT_CHANNEL=chrome` when Playwright's bundled browser is not installed. See UI_SPECIFICATION §05, BUSINESS_LOGIC (Refuel, Fuel prices), WORKFLOWS, API, DATABASE_SCHEMA, DESIGN_SYSTEM, TESTING, DECISIONS (M7) and `docs/PROGRESS.md`.

## J8. Milestone 8 — Expenses

M8 is merged through PR #14 (`8d6e88d`). The owner reduced the planned Statistics & Expenses page on 5 Dec 2026 to a simple Expenses page built only from reliable data (ADR-020): route `/statistics-expenses` kept, title and navigation label "Expenses"; year chips; Total spent (current-year comparison with the same range last year when owned for all of it), Average per month (owned days ÷ 30.4375), expense count; category bars linking to History (category + year) or, for refuels, the Fuel page; the five biggest expenses linking to their records; a per-year chart with a table view (All time, ≥ 2 years); the cost of ownership line (All time, with a purchase price). Every figure derives on the server from all canonical expense rows of the vehicle, refuel-owned ones included (`ExpenseStatisticsRepository`, `packages/domain/src/expense-statistics.ts`, `ExpenseStatisticsService`), with "≈" for estimates and date ranges crossing a period end and unknown amounts never €0. No migration, dependency or API route; the year chips and chart chrome are now shared with the Fuel page. Deferred until the worker runs on a hosted server: Mileage & Activity, heatmap, seasonal comparison, cost/km and fuel/km; also deferred: depreciation/TCO, custom ranges, a monthly costs chart and an Overview costs card. The unexplained per-test time limits in `wheels-tires.spec.ts` and `attachments.spec.ts` were measured and cleaned up (TESTING). See UI_SPECIFICATION §06, BUSINESS_LOGIC (M8 expense statistics), DESIGN_SYSTEM (Expenses), TESTING, DECISIONS (M8) and `docs/PROGRESS.md`.

## J9. Milestone 9 — Modifications

M9 is implemented on `feat/m9-modifications` (from `8d6e88d`): `321fb94` (feature) and `c651f0e` (owner UI test follow-up: one "Add modification" button in the empty state; category icons Lucide `Engine`, the M6 `TireIcon` and four custom Lucide-grid icons for Exhaust, Suspension, Brakes and Interior, see DESIGN_SYSTEM). The owner applied migration `0015` to `mboard_dev` after the web review on 6 Dec 2026 and tested M9 on real data (modifications and expense links entered through the UI; no data written by code). The PR is pending. Owner decisions of 6 Dec 2026 (ADR-021): Track Days is a separate later milestone (nothing built, M10–M12 not renumbered); a fixed list of nine categories plus up to ten custom label/value fields; one record per purchase with no expense splits, the cost derived from linked expense rows; wheel sets and spacers stay in Wheels & Tires, hub-level changes are modifications; photos and PDFs on modifications; any non-fuel expense can link to a modification (an expense belongs to a tire set or a modification, not both); planned modifications stay Maintenance tasks; the placeholder page is replaced. Forward migration `0015_m9_modifications` (additive) adds `modifications` and `modification_attachments` with forced RLS, web grants and no worker grant, plus `expenses.modification_id` with the `expenses_single_link` and `expenses_modification_not_fuel` CHECKs; existing rows are unchanged. The owner applied it to `mboard_dev` after the web review (6 Dec 2026). The domain adds `modifications.ts` and `ModificationService`; `ModificationRepository` follows the M6 pattern (idempotent create replays on the same vehicle). The API adds `GET/POST /api/v1/vehicles/{vehicleId}/modifications` and `PATCH/DELETE …/{modificationId}`; expenses accept `modificationId`, attachments the target kind `modification`. The web app adds the `/modifications` page (Installed/Removed/All chips, rows with category icons and the derived cost, `?mod=` detail with files and linked expenses, add/edit, mark as removed, delete only without linked expenses or files) and a "Modification" select in the expense form (hidden for Fuel). No dependency was added. Deferred: Track Days, planned modifications, install/removal entries in History, `replaced_by` chains, expense splits, an Overview/Expenses modifications card and the factory/current comparison (later dropped in M10a). M9 was approved and merged through PR #15 (`ff0d653`). See UI_SPECIFICATION §07, BUSINESS_LOGIC (Modifications), WORKFLOWS, API, DATABASE_SCHEMA, TESTING, DECISIONS (M9), ADR-021 and `docs/PROGRESS.md`.

## J10. Milestone 10a — Factory Specification and the BMW vehicle image

M10a was implemented on `feat/m10a-factory-specification` (from `ff0d653`) as `feat: M10a factory specification` and merged through PR #16 (`6ba13b1`) with its follow-ups. Owner decisions of 6–7 Dec 2026 (ADR-022): roadmap item 10 split into 10a (this) and 10b (Gallery, nothing built); no factory-versus-current comparison; the owner uploads the BMW CarData archive XML (preview, then apply) and edits facts and option codes by hand; new dependency `fast-xml-parser@5.12.1` (exact pin, newest version clearing the package-age policy); no live BMW request; option names in BMW's wording with obvious typos tidied (58-entry catalogue, BMW wording searchable); the Overview hero shows the image mirrored (CSS only), the Factory page unmirrored; paint as text only, never a colour swatch. Only the archive's root VIN, `basicVehicleData` and `vehicleImage` are read (VIN must match: 422 `vehicle_vin_missing` / `archive_vin_mismatch`; 400 `invalid_archive` for wrong root, missing basic data, `<!DOCTYPE`/`<!ENTITY`, invalid UTF-8; 5 MB streamed limit); the file is not kept; the image goes through the M5b pipeline with transparency kept. Forward migration `0016_m10a_factory_specification` (additive) adds `factory_facts`, `factory_options` and `factory_attachments` (roles `vehicle_image`/`document`, one image per vehicle) with forced RLS, web grants and no worker grant; existing rows and `vehicles` are unchanged; **it is not applied to `mboard_dev`** — the owner applies it after reviewing the pushed SHA. The domain adds `factory.ts`, `factory-options-catalogue.ts` and `FactorySpecificationService`; `FactoryRepository` applies the pure import plan in one transaction under a per-vehicle advisory lock. The API adds `GET …/factory-specification`, `POST …/import?mode=preview|apply`, `PATCH …/facts`, `POST …/options`, `PATCH/DELETE …/options/{code}` and `DELETE …/image`; attachments accept the target kind `factory_specification`. The web app replaces the placeholder with the page (hero, fact groups, option codes with search/technical toggle/row menu, build sheet and documents, import and edit dialogs) and extends the Overview hero (mirrored image, paint line, "Factory specification" link). Deferred: a live basicData/image fetch for connected vehicles (before a friends beta), the gallery and "use my own photo" (M10b), a vehicle image in My Garage, the image on guest links (M11), the comparison (dropped). Follow-up of 7 Dec 2026 (`fix: M10a hero image sizing`, owner UI test): the vehicle image is trimmed of transparent margins at import (alpha only, 1 px border; re-importing an earlier archive shows "replaced" once), the Overview paint line is removed, and both heroes size the car by its own aspect ratio beside the text (container query at a 640 px card content width) without adding card height. See UI_SPECIFICATION §01/§09, BUSINESS_LOGIC (Factory specification), WORKFLOWS, API, DATABASE_SCHEMA, BMW_INTEGRATION, TESTING, DECISIONS (M10a), ADR-022 and `docs/PROGRESS.md`.

## J11. Milestone 10b — Gallery

M10b is implemented on `feat/m10b-gallery` (from `6ba13b1`) as `feat: M10b gallery`; the PR is pending. Owner decisions of 7 Dec 2026 (ADR-023): photos and albums only (no video links); the gallery shows only photos uploaded to it (record attachments stay with their records, no cross-linking); the Overview keeps the BMW image (no "use my own photo"); photos sort by the date taken with new dependency `exif-reader@2.0.3` (exact pin, newest version clearing the package-age policy); select mode with Add to album, Remove from album and Delete; albums are references (a photo in several albums, deleting an album keeps its photos); JPEG/PNG/WebP accepted and HEIC refused with a clear message. Uploads are one photo per request (≤ 20 MB streamed, magic bytes only); `SharpGalleryProcessor` decodes once, applies the orientation and stores a metadata-free WebP (≤ 2560 px, quality 82) and a 480 px WebP thumbnail (quality 75); the original is never kept; only EXIF `DateTimeOriginal`/`DateTimeDigitized` is read (1990 to one day ahead), never `DateTime`, GPS or any other field. A separate 500 MB per-owner quota counts both files (`413 gallery_quota_exceeded`), checked under the vehicle share lock and the owner's gallery advisory lock; refused or failed uploads remove their files; deletions remove files after the commit; `storage:verify` knows gallery keys. Forward migration `0017_m10b_gallery` (additive) adds `gallery_photos`, `gallery_albums` and `gallery_album_photos` (the cover a composite FK to the album's own link row) with forced RLS, web grants and no worker grant; `attachments` and the records quota are unchanged; **it is not applied to `mboard_dev`** — the owner applies it after reviewing the pushed SHA. The domain adds `gallery.ts` and `GalleryService`; `GalleryRepository` pages by a keyset cursor over `coalesce(taken_local, Tallinn added time)`, created time and id. The API adds `GET …/gallery` (usage, albums, the first page), `GET …/gallery/photos` (cursor, album), `POST …/gallery/photos` (multipart), `PATCH/DELETE …/photos/{photoId}`, `POST …/photos/delete` (≤ 100), `GET …/photos/{photoId}/content?size=thumb|full[&download=1]` (hardened headers), `GET/POST …/gallery/albums`, `PATCH/DELETE …/albums/{albumId}` and `POST/DELETE …/albums/{albumId}/photos`. The web app replaces the placeholder `/gallery` page (usage bar, albums, the photo grid with "Show more", the album page `?album=`, the viewer `?photo=` with deep links and a fixed image area, select mode, the upload dialog with up to 20 files) and enables the "Add photo" quick action (`/gallery?upload=1`). Deferred: video links, record photos in the gallery, "use my own photo", favourites/search/filters, the storage overview in Settings and album guest links (M11), real iPhone testing (M12), HEIC decoding. Follow-up of 8 Dec 2026 (owner UI test; the owner had applied `0017` to `mboard_dev`): the viewer's image area shows the photo's already-loaded thumbnail blurred (40 px), saturated (1.4) and darkened (0.38) behind the photo instead of black bars; owner decision amending ADR-023: "GPS is read in memory only to derive the nearest town name; coordinates are never stored, logged or sent anywhere" — the nearest town within 30 km from an offline GeoNames `cities1000` list (CC BY 4.0; committed generated asset `packages/integrations/data/places-cities1000.tsv.gz`, 1.9 MB, from `scripts/generate-place-names.ts`; `THIRD_PARTY_NOTICES.md`; no npm dependency), stored by additive migration `0018_m10b_photo_location` (`place_name`, `place_country_code`, both or neither; existing photos have no place) — **not applied to `mboard_dev`**; payloads carry `place: { name, countryCode } | null`; the viewer shows "Tartu, Estonia" with a custom filled map pin under the title. Out of scope: maps, editing the place or the capture date, guest-link visibility (M11 hides the place by default). See UI_SPECIFICATION §10, WORKFLOWS, BUSINESS_LOGIC, API, SECURITY, DATABASE_SCHEMA, TESTING, DECISIONS (M10b), ADR-023 and `docs/PROGRESS.md`.

## J12. Milestone 11a — Settings

M11a was implemented on `feat/m11a-settings` (from `74fed47`) as `feat: M11a settings` and merged through PR #19 (`6baede6`). Owner decisions of 11 Dec 2026 (ADR-024): item 11 split into 11a and 11b (guest links); email reminders and two-factor moved to M12. Settings has one page per section (`/settings/{account,garage,bmw,data,admin}`); `components/settings/settings-shell.tsx` is the frame. `GET /api/v1/export` streams a ZIP planned by the domain's `data-export.ts` (pure) from one `REPEATABLE READ` snapshot (`DataExportRepository`) through `@mboard/integrations/zip` (`yazl`). `DELETE /api/v1/vehicles/{id}` now deletes an archived vehicle permanently (archiving is `POST …/archive`), through the function `delete_archived_vehicle` of migration `0019`. **A new table that belongs to a vehicle must be added to that function in its own migration, to the export and to `apps/web/test/full-vehicle.ts`; `settings.integration.test.ts` fails until it is.** Administration uses `storage_usage_by_owner` (sums only). Icons come from `apps/web/icons/mboard-icon.svg` through `pnpm icons`; there is no service worker. The owner has reviewed `0019` and applied it to `mboard_dev`.

Follow-up after the owner's UI test of 11 Dec 2026 (`fix: M11a follow-up after owner test`; no migration, no dependency): section cards at most 960 px wide; transparent tab icons (the app icons keep the dark tile); the stale-session message in the muted colour; session names such as "Chrome on Windows" (`clientLabel` in `packages/domain/src/client-label.ts`, display only); Administration wording; the invitation form, which read `event.currentTarget` after its request, when React has already cleared it; and "Total approximate" in `csv/service-history.csv`. The invitation lifetime is now one constant (`apps/web/lib/invitation-rules.ts`).

CI fix of 11 Dec 2026 (`fix: M11a settings two-column layout from 1024 px`): the section list stands beside a section only from 1024 px; tablets below that use the phone pattern.

## J13. Milestone 11b — Guest links

M11b is implemented on `feat/m11b-guest-links` (from `6baede6`) as `feat: M11b guest links`, pending owner review. Owner decisions of 11 Dec 2026 (ADR-025): read-only links to one vehicle for a buyer, live data, 1/7/30-day expiry, per-link choices (VIN on, costs/documents/photo places off, albums per link), the BMW image shown, view counts for the owner, no editing of a link. Migration `0020` (two tables with forced RLS, `resolve_guest_link`, `delete_archived_vehicle` replaced) has been reviewed and applied to `mboard_dev` by the owner.

Follow-up after the owner's UI test (12 Dec 2026, `fix: M11b follow-up after owner test`; no migration, no dependency, behaviour and scope unchanged): the guest page shows 10 history entries before "Show all"; services, issues and tasks (issues first), modifications and tire sets are card grids (one column below 640 px, never more columns than cards; tires up to three from 1024 px); a service card has the deciding line (`primaryDueLine`) and "Last: …" (`lastPerformedShortText`) in `lib/maintenance-presentation.ts`; long descriptions and notes are clamped with "More"/"Less" (`components/share/clamped-text.tsx`); the factory fact groups of both the guest page and the owner's page flow in CSS columns (`components/factory/fact-group-columns.tsx`); the owner's gallery viewer end buttons are `aria-disabled` and the viewer takes focus on open; the share dialog's Name has no placeholder. E2E layout checks use `columnCount` and `expectFlowingColumns` in `apps/web/e2e/helpers.ts`.

Map: `packages/domain/src/guest-links.ts` (rules, service) and `guest-view.ts` (the guest view model, cost and document rules); `packages/db/src/guest-link-repository.ts` (`GuestLinkRepository`, read-only `GuestViewRepository`, secret and hash); `apps/web/lib/server/guest-access.ts` (cookie, failed-lookup limiter, neutral page, headers), `guest-link-http.ts`, `apps/web/lib/guest-page-rules.ts` (CSP), `apps/web/proxy.ts` (nonce CSP for `/share`); routes `app/share/[secret]/route.ts`, `app/share/page.tsx`, `app/share/files/[kind]/[id]/route.ts`, `app/api/v1/guest-links/**`; UI `app/(dashboard)/settings/sharing/page.tsx`, `components/settings/sharing-manager.tsx`, `components/share/*`, `lib/share-presentation.ts`. Also: the test-only email-verification limit for the E2E seed (`apps/web/e2e/seed-environment.mjs`) and the invitation form's failed-request fix (`apps/web/lib/client/invitations.ts`). A new table that belongs to a vehicle must still be added to `delete_archived_vehicle` and `apps/web/test/full-vehicle.ts`. Links work only on the owner's computer until M12 hosting; test them in a private window.

## J14. Milestone 12a — Go live for the owner

M12a was implemented on `feat/m12a-go-live` (from `c5f675d`) as `feat: M12a go live` and merged through PR #21 (`6afe89f`, tag `v0.12.0`; live since 21 Dec 2026, see J15 for the go-live record). Owner decisions of 12–14 Dec 2026 (ADR-026): OVHcloud VPS-1 (amended 21 Dec 2026: a netcup VPS 500 G12.5, because VPS-1 was sold out) with Ubuntu 24.04 and Docker Compose, `mboard.ee`, images built by CI and pulled from public GHCR packages, Resend email, restic backups to Backblaze B2 (7 daily, 4 weekly, 3 monthly), Healthchecks.io alerts, the owner's data moved with the backup tooling, personal BMW allowed in production for the owner only, no access log; two-factor sign-in is M12b and email reminders M12c.

Map: `Dockerfile` (targets `web`, `worker`, `tools`), `.dockerignore`, `compose.production.yaml`, `infra/caddy/` (Caddyfile and the `www`/HSTS snippets), `infra/postgres/init-production.sh`, `infra/ops/mboard-ops.sh` (the tools image's commands) with `apps/worker/src/ops/cli.ts`, `infra/smoke/` (the production stack smoke test), `infra/drill/compose.yaml` (drills on the owner's PC), `infra/production.env.example`, `scripts/generate-production-env.sh`, `scripts/deploy.sh`, `scripts/mboard-compose.sh`, `.github/workflows/images.yml` (publish on `v*`) and the CI job "Production stack"; `packages/db/src/operations-repository.ts`, `storage-verification.ts`, migration `0021`; `apps/worker/src/heartbeat.ts`; `apps/web/lib/content-security-policy.ts`, `proxy.ts`, `next.config.ts` (headers, standalone output), `lib/server/resend.ts`, `lib/email-templates.ts`, `lib/server/health.ts` with `app/api/health`; the Administration health rows. The runbook is `docs/DEPLOYMENT.md`.

The owner's steps after the merge (tag, GHCR visibility, server set-up, first deploy, transfer, BMW, drill, HSTS) are numbered in `docs/DEPLOYMENT.md`. `mboard_dev` stays frozen after the transfer.

## J15. Milestone 12b — Two-factor sign-in

M12b was implemented on `feat/m12b-two-factor` (from `6afe89f`) as `feat: M12b two-factor sign-in` and merged through PR #22 (`5c52754`, tag `v0.13.0`, live). Owner decisions of 21 Dec 2026 (ADR-027): M12b is two-factor alone (email reminders, performance and pilot findings are M12c); an authenticator app plus 10 backup codes; "Remember this device for 30 days" off by default; optional per user.

**Follow-up after the owner's review and UI test (21 Dec 2026), committed as `fix: M12b sign-in navigation and data time`:** the web review approved `c59c986` including migration `0022`, which the owner applied to `mboard_dev`; the owner's M12b UI test on `http://localhost:3000` passed. Pilot record: the first real drive after go-live (21 Dec) updated odometer, fuel and range through the live stream without a manual sync, and the odometer matched the MyBMW app. Changes: sign-in and sign-out move with a full page load (`apps/web/lib/client/full-page-load.ts`) with the pending text kept until the new page loads, a refused sign-out says so, and the sign-in page explains a page that never becomes interactive (DECISIONS "Follow-up after the owner's UI test"); the Overview status line shows when data last arrived, "Live · last data received <time>" (ADR-014 amendment; `OverviewLinkRecord.lastDataReceivedAt`, no migration), and Settings labels the REST time "Last full sync"; ADR-027 and API.md corrected (turning off needs a valid session, not a fresh one). New E2E `sign-in-navigation.spec.ts` (seed `e2e-m12b-nav-<project>`).

**Go-live record (M12a):** merged through PR #21 (`6afe89f`), tagged `v0.12.0`, live since 21 Dec 2026. The owner verified the HTTPS certificate, the `www` redirect, Resend delivery (a password reset), restic backups to B2, a restore drill on the PC from a production backup, both Healthchecks checks, the iPhone home-screen app and the BMW re-authorization in production (REST snapshot and stream subscribed). Still open: live values after a real drive, HSTS (planned from 24 Dec 2026). Hosting: netcup VPS 500 G12.5 (2 vCore, 4 GB RAM, 64 GB SSD, €9.90 a month including VAT, monthly), because the OVHcloud VPS-1 was sold out.

Map: `apps/web/lib/auth.ts` (the plugin's configuration, the gap closures in `databaseHooks`, the code-step admission check, audits, `DISABLED_AUTH_PATHS`), `apps/web/lib/server/env.ts` (`TWO_FACTOR_RATE_LIMITS`, `twoFactorIssuer`), `packages/db/src/two-factor-repository.ts` (`TwoFactorRepository`, `resetTwoFactor`), migration `0022`, `operations-repository.ts` (`purgeAfterTransfer` also clears two-factor), `apps/worker/src/ops/cli.ts` and `infra/ops/mboard-ops.sh` (`reset-two-factor`); UI `components/login-form.tsx` (code step), `components/settings/two-factor-card.tsx` and `qr-code.tsx`, `lib/client/two-factor.ts`, `lib/two-factor-presentation.ts`, `lib/qr.ts` (`lean-qr`), `lib/server/two-factor-status.ts`; tests `lib/two-factor.integration.test.ts`, `e2e/two-factor.spec.ts`, `test/totp.ts` (RFC 6238 for tests). M12a corrections: `scripts/generate-production-env.sh` asks about `www`, `scripts/deploy.sh` pulls before it switches (`scripts/deploy.test.ts`). The "Lost phone" runbook is in `docs/DEPLOYMENT.md`. **Changing `BETTER_AUTH_SECRET` makes every two-factor secret unreadable** (reset each account with `reset-two-factor`).

## J16. Milestone 12c — Polish, help and performance

M12c is implemented on `feat/m12c-polish` (from `5c52754`) as `feat: M12c polish, help and performance` (`17a28c6`, approved by the web review; the owner's local UI test passed — page headers, Overview hero, Expenses with Cost per km, Help, Gallery 6 albums and 30 photos, Track Days hidden, narrow window; the My Garage list limit wasn't visible locally with four readings and is covered by E2E and checked in production) and the follow-up `fix: M12c add buttons` (Fuel's "Add refuel" in the page-action row, the Plus icon on page-level "Add expense"); merge pending. Scope: the owner's iPhone sweep of 22–26 Dec 2026 (DECISIONS "Milestone 12c"). No migration, no dependency, no data-model change; `mboard_dev` and production untouched.

Changes: `PageHeader` has no description; `formatRecentTime` in `lib/time-format.ts` ("today, 19:24"/"yesterday, 23:25") for the Overview status line; the hero without a provider chip (`heroModeLabel`, "Synthetic mock" for mock only; ADR-014 amendment); `maintenanceOdometerLine`; Fuel summary of three cards; Expenses "Add expense" (`ExpenseLauncher`) and the All-time Cost per km (`costPerKm` in `packages/domain/src/expense-statistics.ts`, `ExpenseStatisticsService` takes the odometer port; ADR-020 amendment); `GALLERY_PAGE_SIZE = 30` and `GALLERY_ALBUMS_SHOWN = 6`; My Garage `OdometerHistory` (10, then "Show all (n)"); iOS date-field CSS in `globals.css`; `mockBmwConnectionAllowed()` in `lib/server/bmw-gate.ts` (hidden in the UI and `403 mock_unavailable` when `APP_ENV=production`), `lib/bmw-presentation.ts`; "Import BMW archive (XML)"; Track Days out of `lib/navigation.ts`, its page and `placeholder-page.tsx` deleted (`/track-days` 404); `/settings/help` with `lib/help-content.ts` and `components/ui/disclosure.tsx`; `packages/domain` `"sideEffects": false`. Tests: `e2e/polish.spec.ts` (seed `e2e-m12c-<project>`, `e2e-m12c-admin-<project>`), the opt-in `e2e/performance.spec.ts` (`MBOARD_PERF=1`) with `e2e/perf-seed.ts` (`pnpm --filter @mboard/web e2e:perf-seed`, the synthetic 10× owner); TESTING "Performance baseline".

## J17. Milestone 12d — Email reminders

M12d is implemented on `feat/m12d-reminders` (from `be661c5`). ADR-028 has the rules, the claim, the handling of uncertain deliveries and the known limits; `docs/DEPLOYMENT.md`, "Email reminders (M12d)", has the owner's checks and the emergency stop. `docs/PROGRESS.md` has the current verification state.

Map: `packages/domain/src/reminders.ts` (rules and wording, pure), `packages/db/src/reminder-repository.ts` (preferences, claims) and migration `0023`, `packages/integrations/src/email` (the shared Resend adapter and the reminder email), `apps/worker/src/reminders.ts` (the daily pass), `apps/web/lib/server/reminder-preview.ts`, `apps/web/app/api/v1/reminder-preferences`, `apps/web/components/settings/reminders-card.tsx`.

`mboard_dev` is not migrated: the local app needs `0023` before Settings › Account works on this branch. Unverified: real delivery from the worker, rendering in Gmail, production.

## J18. Milestone 12e — Backups, restore and deploy fixes

M12e is merged through PR #25 (from `d19fe3b`), without a migration or a new dependency. ADR-029 has the decisions (retention, restore safety, rollback with the previous image, memory limits, off-server copy); `docs/DEPLOYMENT.md` has the owner's steps and `docs/TESTING.md`, "Milestone 12e", the tests. `docs/PROGRESS.md` has the current verification state.

Map: `infra/ops/mboard-ops.sh` (backup, check, scheduler, restore, `snapshot-info`, `offsite-copy`), `apps/worker/src/ops` (reports, snapshot summary, purge), `scripts/deploy.sh`, `scripts/rollback.sh` and their shared `scripts/lib/production.sh`, `scripts/check-release-commit.sh` (gate of the "Images" workflow), `infra/drill/compose.yaml` (drill and off-server copy on the PC), `infra/smoke` (three test scripts).

Two things to keep in mind: a rollback runs the **previous** tag's image and files, so `rollback.sh` must work with older versions; and after each release `MBOARD_SMOKE_PREVIOUS` in `infra/smoke/rollback-smoke.sh` should name the newest published tag.

Unverified: real Backblaze B2 and its read-only key, the real server, a disk that is really full.

## J19. Milestone 12f — BMW reliability and alarms

M12f is merged (PR #26, `8801f3a`, `v0.17.0`), with the additive migration `0024_m12f_bmw_reliability`. ADR-030 has the decisions; `docs/BMW_INTEGRATION.md`, "Failure handling", the rules; `docs/DEPLOYMENT.md` the owner's steps (the `mboard-data` check **before** `v0.17.0`, "BMW stopped sending data", the encryption key); `docs/TESTING.md`, "Milestone 12f", the tests. `docs/PROGRESS.md` has the current verification state.

Map: `apps/worker/src/bmw-tokens.ts` (refresh, pauses), `bmw-stream.ts` (one connection's stream session), `data-alarm.ts`, `clock.ts` and `log.ts`; `packages/integrations/src/bmw-mqtt.ts` (client, message parsing, refusals) and `bmw-credentials.ts`; `packages/db/src/bmw-repositories.ts` (lease with the 65 seconds, snapshots after an interruption, sign-in, one car per connection); `apps/web/lib/server/bmw-mapping.ts` and the routes under `apps/web/app/api/v1/bmw`; `apps/web/lib/bmw-presentation.ts` and `data-alarm-presentation.ts` (every sentence).

Three things to keep in mind: **no test or script may contact BMW**, and the guard in `packages/integrations/test` must stay in both Vitest configurations; the pause after failed refreshes is in the worker's memory only; and a new error code of the worker needs a sentence in `bmw-presentation.ts`, otherwise the page shows the general one.

Unverified: BMW's real behaviour in every failure case, Healthchecks with the new check, production.

## J20. Milestone 12g — Sign-in and web security

M12g is implemented on `feat/m12g-auth-security` (from `8801f3a`) with the additive migration `0025_m12g_auth_security`. ADR-031 has the decisions; `docs/SECURITY.md` and `docs/API.md`, "Milestone 12g", the rules; `docs/DEPLOYMENT.md` "Withdraw a person's access", "Every month: updates" and the steps for `v0.18.0`; `docs/TESTING.md`, "Milestone 12g", the tests. `docs/PROGRESS.md` has the current verification state.

Map: `apps/web/lib/auth.ts` with `lib/server/sign-in-limits.ts`, `account-email.ts`, `background-tasks.ts`, `session-lifetime.ts`, `log.ts`, `text-validation.ts`, `upload-slots.ts` and `user-access.ts`; `packages/db/src/rate-limiter.ts`, `access-repository.ts` and `query-errors.ts`; `apps/web/lib/auth-form-presentation.ts` (every sentence of the forms); `apps/worker/src/ops/cli.ts` (the two commands); `.github/dependabot.yml`.

Four things to keep in mind: a log line never contains an error's message, only `errorCode()`; a new route that catches errors ends with `invalidRequest`, which answers `400` only for wrong input; a new free-text field uses `text-validation.ts`; and a base image is written out in its `FROM` or `image:` line, otherwise Dependabot doesn't see it.

Unverified: Resend with the new emails, Dependabot's first pull requests, production.

## K. Remaining roadmap

- M4: real/mock Overview and freshness presentation (merged).
- M5a: maintenance catalogue/custom types, schedules with baseline, computed-on-read due status, service events, work items, expenses, action items, History, Overview sections, quick actions and the VIN policy (merged).
- M5b: private file storage and attachments on events, expenses and action items (merged).
- M5c: history provenance, precision, ownership and the one-off owner-run history import (merged). CBS UI is deferred until descriptor data is verified; reminder delivery is M12.
- M5d: UI polish of History, Maintenance action items, the Overview order and My Garage (merged).
- M6: wheels, tire sets, usage periods, switching, change wheels and known/unknown distance (merged).
- M7: manual fuel log with stations, refuel-owned expenses and spending statistics (merged). Candidates, consumption and receipts are deferred; fuel prices and logos dropped.
- M8: the Expenses page derived from canonical expense rows (merged). Mileage statistics, heatmap, cost/km and fuel/km are deferred until the worker runs on a hosted server; depreciation/TCO deferred.
- M9: modifications with fixed categories, custom fields, files and costs derived from linked expenses (merged).
- Track Days (separate later milestone, not numbered): events, setups, optional timing and rights-cleared map assets.
- M10a: factory specification from the owner's CarData archive and hand entry, and the BMW vehicle image (merged).
- M10b: private gallery of photos and albums with optimization, EXIF date ordering, a 500 MB quota, a blurred viewer background and the town a photo was taken in (merged). Video links and "use my own photo" deferred.
- M11a: Settings pages, change password, export, permanent vehicle deletion, administration and PWA basics (merged).
- M11b: read-only guest links for a buyer with per-link choices, expiry, revocation and view counts (merged).
- M12a: go live for the owner — production images and compose, Caddy/HTTPS, backups and restore tooling, the data move, the worker heartbeat, app-wide CSP, hosted personal BMW (merged, live since 21 Dec 2026; ADR-026).
- M12b: two-factor sign-in (merged through PR #22, tagged `v0.13.0`, live; ADR-027).
- M12c: polish from the owner's iPhone sweep, Settings › Help and a performance baseline (merged through PR #23, tagged `v0.14.0`, live).
- M12d: email reminders from the worker, one a day at 08:00 (merged through PR #24, tagged `v0.15.0`, live; ADR-028).
- M12e: backups, restore and deploy fixes (merged through PR #25, tagged `v0.16.0`, live; ADR-029).
- M12f: BMW reliability and alarms (merged through PR #26, tagged `v0.17.0`, live; ADR-030, migration `0024`).
- M12g: sign-in and web security (implemented, pending review; ADR-031, migration `0025`).
- M12h: one further fix round with its own prompt.
- Track Days: its own milestone after M12h (route hidden and 404 since M12c).
- M13: invite-only manual friends beta; connected friends require a separate BMW/provider/legal/privacy gate.

Dependencies flow from canonical records: Overview consumes existing data; maintenance/history establishes events/expenses/attachments; tires and fuel add their canonical records; statistics derives only from adequately covered records; media/storage precedes broader attachments/sharing; deployment follows backup/restore and security verification.

## L. Future development workflow

1. Owner and Claude web discuss and approve one milestone/task.
2. Claude web prepares a bounded implementation prompt.
3. Claude Code verifies branch, baseline, worktree, docs, and runtime state, then implements on a dedicated branch.
4. Claude Code runs proportionate complete verification and reports actual failures, corrections, counts, limitations, and data/migration impact.
5. Owner verifies relevant UI and behavior.
6. Obtain independent review where security or complexity warrants it.
7. Correct meaningful findings and rerun affected suites.
8. Commit and push only when authorized.
9. Open a PR, require successful CI and explicit owner approval, then merge.
10. Synchronize local `main` and update durable continuity documentation.

Claude web cannot see local uncommitted changes, development-database contents, local settings, or process state unless the owner supplies that evidence. Only one coding agent modifies the tree at a time.

## Local Claude Code safeguards

The official VS Code extension version observed during this handoff was 2.1.332; the standalone `claude` CLI was not available on the PowerShell path. Root `CLAUDE.md` imports `AGENTS.md`; do not run `/init`.

Official references: [project instructions and imports](https://code.claude.com/docs/en/memory), [settings scope and precedence](https://code.claude.com/docs/en/settings), and [permission rule syntax](https://code.claude.com/docs/en/permissions).

Project-local `.claude/settings.local.json` is intentionally ignored. The current template contains 60 deny rules covering built-in Read/Edit access to `private`, backups, uploads, the private attachment storage `.mboard-storage/`, credentials, real `.env*` files, logs, local database files, BMW raw snapshots, and common key/archive/raw-data/media formats, plus reads/writes outside the workspace. A same-file negation keeps tracked `.env.example` available. It disables bypass-permissions mode and adds no blanket shell allow rules.

For a new checkout, copy the tracked, non-personal template and then verify it in Claude Code:

```powershell
New-Item -ItemType Directory -Force .claude | Out-Null
if (Test-Path .claude/settings.local.json) {
  Write-Warning "Existing local settings preserved. Review the template and merge missing safeguards manually."
} else {
  Copy-Item .claude/settings.local.example.json .claude/settings.local.json
}
git check-ignore -v .claude/settings.local.json
```

Never overwrite an existing local settings file with the template. When one exists, compare the files and merge only missing `permissions.deny` entries and safeguard keys while preserving existing valid settings, approvals, hooks, and unrelated preferences. Confirm the resulting rules in `/permissions` and the instruction files in `/context all`. Keep `.env.example` as the only environment-template exception. Do not commit the local file or copy personal approvals between machines. The template is compatible with the observed extension version; if a future version reports a rule invalid, consult the current official permission documentation before changing it.

These rules are defense in depth, not a complete filesystem sandbox. Built-in file tools and recognized shell file commands honor them, but arbitrary scripts/subprocesses may not. Never use PowerShell, Bash, Node, Python, plugins, MCP tools, or external programs to bypass the restrictions. Leave actual deny-rule runtime testing to the first owner-controlled Claude Code session; validate with synthetic paths, not sensitive files.

## M. First Claude Code session

Copy this prompt into a fresh owner-controlled Claude Code session:

```text
You are onboarding to MBoard in read-only mode. Read root CLAUDE.md (including its @AGENTS.md import), docs/HANDOFF.md, docs/PROGRESS.md, docs/ROADMAP.md, and the relevant project/UI/business/workflow/security specifications. Verify the actual Git branch, HEAD, working tree, tracked manifests, and documented architecture rather than relying on remembered or Claude web context.

Confirm your understanding of the completed and merged Milestone 3 baseline, explain the web/worker/shared-package/PostgreSQL/auth/provider architecture, summarize tenant and credential boundaries, and identify Milestone 4's intended scope plus unresolved owner decisions. Confirm that mock mode is the default, personal BMW is owner-only/local/disabled by default, hosted friends remain prohibited, and development data/applied migrations/private files must be preserved.

During onboarding make no edits, commits, live BMW or other external provider requests, worker starts, database mutations/resets, environment changes, or private-file reads. Do not run /init. Report any material documentation inconsistency, then wait for explicit owner approval and a separate implementation prompt before beginning Milestone 4.
```
