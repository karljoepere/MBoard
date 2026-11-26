# Development progress

Last implementation update: 2026-11-26. Milestone 1 and its requested review fixes are implemented locally on `feat/bootstrap`; automated and visual checks pass, and final owner approval is pending.

- [x] Product scope, name, design language, eleven UI mockups and corrections approved.
- [x] Local personal CarData feasibility: device OAuth, REST data and actual MQTT messages received. Production refresh/reconnect not proven.
- [x] Technical architecture selected in principle (modular monolith, web + worker, PostgreSQL, private EU VPS later).
- [x] Documentation and initial local project package assembled.
- [x] Repository initialized with remote `origin`, initial handoff commit `c36f414`, and `feat/bootstrap` branch.
- [ ] 1 Bootstrap — implementation and checks complete; owner UI/code review still required before definition of done.
- [ ] 2 Identity/database and tenant isolation.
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

## Session log template
Date / milestone / branch / files changed / actual commands and outcomes / screenshots or manual test steps / unresolved risks / migration impact / user review status / next approved task.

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
