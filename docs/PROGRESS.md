# Development progress

Last implementation update: 2026-11-26. Milestone 1 was approved, passed GitHub Actions, and merged through PR #1 at baseline `e469990`. Milestone 2 was pushed and reviewed at `b18b5e3`; the limited final review fixes are implemented locally on `feat/identity-database`, automated checks pass, and final owner approval is pending.

- [x] Product scope, name, design language, eleven UI mockups and corrections approved.
- [x] Local personal CarData feasibility: device OAuth, REST data and actual MQTT messages received. Production refresh/reconnect not proven.
- [x] Technical architecture selected in principle (modular monolith, web + worker, PostgreSQL, private EU VPS later).
- [x] Documentation and initial local project package assembled.
- [x] Repository initialized with remote `origin`, initial handoff commit `c36f414`, and `feat/bootstrap` branch.
- [x] 1 Bootstrap — approved and merged through PR #1.
- [ ] 2 Identity/database and tenant isolation — implementation/checks complete; owner review pending.
- [ ] 3 BMW mock then owner-only live adapter.
- [ ] 4 Overview.
- [ ] 5 Maintenance + History.
- [ ] 6 Wheels & Tires.
- [ ] 7 Fuel & Consumption.
- [ ] 8 Statistics & Expenses.
- [ ] 9 Modifications + Track Days.
- [ ] 10 Factory Specification + Gallery.
- [ ] 11 Settings, sharing, reminders, exports, PWA.
- [ ] 12 Hardening, deployment and owner pilot.
- [ ] 13 Invited manual beta; connected friend beta only after explicit provider/terms clearance.

## Review fixes - 2026-11-26 / Milestone 2

- Branch and baseline: clean `feat/identity-database` at pushed/reviewed `b18b5e3` before changes. Scope stayed within the requested Milestone 2 security/consistency review. No dependency change, UI redesign, private-file access, BMW request, deployment, commit, push, merge, or Milestone 3 work occurred.
- Local/test security: development and production-style local start bind `127.0.0.1:3000`; Playwright always starts a new `127.0.0.1:3100` server and never reuses port 3000. Capture configuration requires loopback URLs and production rejects capture. Authentication/invitation/mailbox/API responses set private no-store, no-referrer, and noindex headers. New setups generate independent development/test auth secrets without overwriting existing files; test mode derives purpose-separated effective secrets for legacy files.
- Admission consistency: migration `0002_magical_bastion.sql` adds denied-by-default application access. Invitation consumption locks/revalidates the reservation, expiry, revocation and intended email, then consumes and admits in one transaction. Pending/orphaned users cannot resolve a principal or pass the email sign-in hook; valid retries remove only an unadmitted same-email row. First-admin promotion uses the same admission state and a table lock. Existing pre-migration accounts are explicitly backfilled admitted to preserve reviewed access.
- Garage/odometer: owner advisory locks serialize create/select/archive. Non-selected archive preserves selection; selected archive chooses a deterministic active replacement or clears the last preference. Manual readings reject timestamps over five minutes ahead, return exact replay idempotently, flag same-timestamp conflicts after the first accepted value, preserve legitimate historical insertions, and keep flagged rows out of latest applicable.
- API/proxy: every custom `/api/v1` mutation validates exact configured Origin. Client `x-real-ip` is ignored; email-keyed limits are hashed in PostgreSQL. Forwarded IP interpretation requires explicit proxy CIDRs and remains disabled locally. Anonymous API and member/admin boundaries are covered in browser tests.
- Database/test isolation: destructive reset now accepts only the exact loopback `mboard_test` database after checking environment, matching endpoints, distinct roles, and connected identity. PostgreSQL readiness is checked by `db:up` and migration/reset commands. Migration `0002` replaces blanket runtime table DML with named grants; RLS remains limited to vehicles, selected preferences, and odometer content and does not cover server-only auth/invitation metadata.
- Migration/data impact: `0002` was generated as a new forward migration, applied successfully to `mboard_dev` after readiness verification, and repeatedly applied to fresh `mboard_test`. No development record, database volume, or existing environment secret was deleted or rotated.
- Final local verification: frozen install passed the unchanged lockfile policy; formatting, lint, and typecheck passed; unit tests passed 5 files/20 tests; PostgreSQL integration passed 2 files/16 tests; production build passed; installed-Chrome Playwright passed 15 tests with one expected desktop-only skip on the dedicated port; `git diff --check` passed with Windows line-ending notices only.
- Resolved test-run issues: the first bootstrap-race fixture initially overlooked administrators created by the other integration file and was corrected to snapshot/restore all synthetic administrators. The first expanded E2E run allowed eight workers against a four-connection test pool and produced aborted development-server responses; Playwright is now capped at four and the repeated final suite passed. Better Auth prints an expected seed-time warning that forwarded client IP is unavailable and a conservative shared fallback bucket is used; no client IP header is trusted.
- Remaining limitations: a crash after Better Auth signup can leave an unadmitted row and verification message, but neither can grant private access; retry waits for reservation release/expiry. Pre-migration backfill cannot distinguish any historical orphan from an accepted account. Email-keyed throttling can temporarily throttle a known address. Odometer correction UI, captured-email purge, external production email, HTTPS/proxy deployment, backup/restore, MFA, and account deletion remain out of scope. Production remains disabled. Final owner review is pending; the next single milestone remains Milestone 3 only after explicit approval.

## Session log template
Date / milestone / branch / files changed / actual commands and outcomes / screenshots or manual test steps / unresolved risks / migration impact / user review status / next approved task.

## Session log — 2026-11-26 / Milestone 2

- Branch and baseline: `feat/identity-database` from approved/merged `e469990`; worktree was clean before implementation. No commit, push, merge, deployment, paid resource, private import, or live BMW request was made.
- Infrastructure: pinned `postgres:18.7-bookworm`; localhost-only `127.0.0.1:54329`; health check; persistent `mboard_postgres_data`; separate development/test databases and non-owner runtime roles; unique ignored local/test secrets generated without printing. `db:down` preserves the volume; test reset refuses non-test database names.
- Schema/migrations: Better Auth core tables; user profiles/roles; invitations; vehicles; selected vehicle; manual odometer; minimal audit/email-capture/rate-limit tables. Composite tenant foreign keys, constraints/indexes, per-owner VIN uniqueness, forced RLS on domain content, and transaction-local owner context are implemented. `0001_complete_bucky.sql` adds auth UUID defaults discovered by integration testing and was applied as a forward development migration.
- Authentication: Better Auth 1.7.27 transactional Drizzle adapter; email/password; verified email; database sessions; login/logout/list/revoke; password reset with session revocation; server-side signup blockade; invitation-only registration with intended-email match, hashed token, lease, expiry/revocation/single use; safe first-admin CLI; local-only capture adapter. Production config fails closed; external delivery is deliberately unavailable.
- Domain/UI/API: protected dashboard; actual selected-vehicle Overview; empty garage onboarding; add/edit/select/archive and archived history; append-only manual odometer with own timestamps/provenance and chronological review; administrator invitation controls; `/api/v1` contracts; session controls. Fictional telemetry is not mixed with user vehicles; BMW remains disabled.
- Dependencies: added Better Auth 1.7.27, Drizzle ORM 0.45.4, Drizzle Kit 0.31.11, pg 8.23.1, Zod 4.6.7, dotenv 18.0.10, and `@types/pg` 8.15.6. Better Auth 1.7.28 was under the existing one-day package-age policy, so 1.7.27 was pinned. Official Better Auth PostgreSQL/Drizzle, hooks, email/password, verification/reset, transaction, and rate-limit documentation was checked before implementation. Lockfile policy passed 624/624 entries.
- Final local verification: `pnpm install --frozen-lockfile` passed with the 624-entry supply-chain policy; `pnpm format:check`, `pnpm lint`, and `pnpm typecheck` passed; `pnpm test:unit` passed 3 files/15 tests; `pnpm test:integration` reset the guarded `_test` database, applied both migrations, and passed 2 files/7 tests against real PostgreSQL; `pnpm build` passed; installed-Chrome Playwright passed 13 tests with one expected desktop-only skip across desktop/mobile; `git diff --check` passed with Windows line-ending notices only. The browser suite includes a real foreign vehicle ID and denies forged update/archive/select/odometer requests for the second tenant.
- Local command checks: the fictional seed succeeded against the disposable test database; first-administrator bootstrap succeeded once with an in-memory generated password and a second bootstrap was refused. No owner credential or development administrator was created.
- Visual review: populated Overview captures were inspected at 1440 x 900 and 390 x 844. The actual entered identity/odometer and explicit unavailable states were readable; desktop spacing and mobile 2 x 2 metrics were contained; automated 320/390/1440 checks found no horizontal overflow. The fixed mobile navigation appears once in Playwright's stitched full-page image by design.
- Migration/data impact: two new committed migrations were applied to the local development database. No existing volume or user data was deleted. The isolated test schema was reset repeatedly by the guarded test command. The optional fictional seed was not served by authenticated runtime pages and has no credentials.
- Known limitations/risks: production email adapter, HTTPS/proxy, backups/restore, deployment, account deletion, MFA, captured-email retention, and invitation crash reconciliation remain unimplemented/out of scope. RLS protects current domain tables, while auth/invitation metadata relies on server-only access and authorization. Odometer conflicts are preserved/flagged but have no correction UI yet. The admin bootstrap was not run against development because no owner credential was supplied. Remote GitHub Actions was authored but not run in this local session. An initial local forged-API browser run reused the onboarding fixture and hit the login rate limit; dedicated actors/client buckets corrected that test-only collision, and the final suite passed.
- Review status: implementation is ready for owner code/security/UI review; milestone is not marked done until that review. Next single milestone remains Milestone 3 only after explicit approval; do not start automatically.

## Review fixes — 2026-11-26 / Milestone 1

- Review status: implemented the limited owner-review fixes without starting Milestone 2. No dependency, architecture, package-manager, route-scope, or data-boundary change was made.
- Overview density: the primary readings are now four compact cards on wide desktop and a 2×2 grid on phone widths. Maintenance and tire states occupy a separate secondary row. Cards, hero spacing, and decorative stripes were reduced while retaining accessible text and explicit unknown states.
- Demo presentation: retained clear `Fictional demo` and `No live connection` provenance while removing repeated developer-facing explanations. No vehicle image or replacement logo was added; both remain deferred.
- Navigation matching: active items now match only an exact route or a slash-delimited nested route. Unit coverage includes valid nested paths, trailing slashes, arbitrary-prefix negatives, root behavior, and the approved route list.
- Foundational tests: replaced the type-only fixture assertion with provider behavior and isolation checks; browser coverage now verifies actual mobile route changes, dialog closure, responsive primary-metric layout, horizontal overflow at 320×720, 390×844, and 1440×900, and a 404 response for `/diagnostics`.
- `pnpm format` — passed and formatted the changed source/test files.
- `pnpm format:check` — passed.
- `pnpm lint` — passed with zero warnings.
- `pnpm typecheck` — passed for web, worker, domain, integrations, and database packages.
- `pnpm test:unit` — passed: 2 files, 13 tests.
- `pnpm build` — passed with Next.js 16.4.6; the approved routes and not-found page were generated, with no Diagnostics route.
- `$env:PLAYWRIGHT_CHANNEL = "chrome"; pnpm test:e2e` — passed in installed Chrome: 7 passed, 1 expected desktop skip. The suite ran desktop and mobile projects and covered the new route, dialog, layout, overflow, and missing-route assertions.
- Visual review: captured and inspected Overview at 320×720, 390×844, and 1440×900. The phone cards remain readable and contained at 320 px; the normal phone layout is 2×2; the desktop primary row contains all four metrics; no horizontal overflow was observed.
- Data/migration impact: none. No private files, live services, vehicle imagery, secrets, database migrations, or real records were accessed or introduced.
- Remaining limitations: Overview remains a fictional Milestone 1 shell, not the final Milestone 4 implementation; mutations and feature routes remain intentionally disabled/placeholders; the final logo and vehicle imagery remain deferred; worker and database packages remain intentionally non-functional; remote CI was not run.
- Next single milestone: Milestone 2 identity/database and tenant isolation, only after final owner approval and explicit authorization. Do not start it automatically.

## Session log — 2026-11-26 / Milestone 1

- Branch and baseline: `feat/bootstrap` from `c36f414`; worktree was clean before implementation. No commit, push, merge, deployment, or paid resource was created in this session.
- Tooling inspected: Git 2.52.0, Node 24.13.0, npm 11.6.2, pnpm 12.23.0, Corepack 0.34.5, Docker Engine 29.8.2, Docker Compose 5.6.0, VS Code 1.147.0. Docker Desktop was not started or needed. PowerShell blocks script shims such as `npm.ps1`, so `.cmd` shims were used.
- Implemented: pinned pnpm workspace and lockfile; strict shared TypeScript; Next.js App Router web shell; disabled worker/database boundaries; typed fictional Overview provider; approved dark design tokens and draft independent stripe wordmark; reusable cards/buttons/sheets; desktop sidebar; mobile Overview/Maintenance/+ /History/More navigation; accessible quick-action and More sheets; exactly eleven approved routes with no Diagnostics; honest empty/unknown states; minimal Linux CI.
- Dependency decision: registry-latest ESLint 10 and TypeScript 7 failed current Next lint peer ranges, so compatible stable ESLint 9.39.5 and TypeScript 6.0.3 are pinned. pnpm `allowBuilds` permits only `esbuild` and `sharp`. Lucide 1.80.0 avoids a package-age-policy exception. See ADR-010.
- `pnpm install --frozen-lockfile=false` — passed while resolving pins; lockfile supply-chain policy verified 530/530 entries and peer check reported no issues.
- `pnpm install --frozen-lockfile` — passed against the final lockfile; this is the CI install path.
- `pnpm format:check` — passed.
- `pnpm lint` — passed with zero warnings.
- `pnpm typecheck` — passed for web, worker, domain, integrations, and database packages.
- `pnpm test:unit` — passed: 3 files, 5 tests.
- `pnpm build` — passed with Next.js 16.4.6; all eleven app routes plus not-found were statically generated.
- `$env:PLAYWRIGHT_CHANNEL = "chrome"; pnpm test:e2e` — passed in installed Chrome: 3 passed, 1 expected desktop skip. Route smoke coverage ran at 1440×900 and 390×844; the mobile test covered quick actions and More navigation. Earlier Edge attempts failed because Edge is not installed, and an initial ambiguous test locator was corrected to scope assertions to the dialog.
- Visual review: captured and inspected Overview at 1440×900 and 390×844 plus Maintenance at 390×844. No horizontal overflow or unsupported live state was observed. Full-page mobile screenshots show the fixed bottom bar at its viewport position by design.
- Data/migration impact: none. No database, migration, auth schema, environment secret, private source file, real VIN, real record, upload, or external BMW request was used.
- Known limitations: all mutations are disabled orientation controls; ten feature routes are explicit placeholders; the worker and database packages are intentionally non-functional; the stripe mark is a review draft; no official vehicle image or trademarked BMW logo is bundled; CI has been authored but not run remotely.
- Next single milestone: Milestone 2 identity/database and tenant isolation, only after owner review and explicit approval. Do not start it automatically.
