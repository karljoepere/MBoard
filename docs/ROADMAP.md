# Roadmap — execute one milestone at a time

0. Planning: current package, user reviews architecture, private repo; no deploy. Resolve external terms before connected friends. Check design logo/track assets. Mark actual data imports as draft.
1. Bootstrap: pnpm workspaces, Node LTS, Next.js shell, strict TS, Tailwind/shadcn theme, mobile bottom nav, all routes with explicit placeholder states, mock data, lint/typecheck/test/build. No real data/auth yet; private local. Acceptance: 11 routes, no Diagnostics, desktop/mobile shell matches references, CI reproducible, README commands. Stop for review.
2. Identity/database: Better Auth invite-only and sessions, profile/vehicle, scoped repos, migrations, manual odometer, demo seed, tenant tests. No real BMW. Add env validation and dev DB. Stop for review.
3. BMW mock then personal live adapter: descriptor registry, ingestion, latest/odometer, REST and MQTT, encrypted credentials/refresh, lease/backoff, sync health. Live test only owner authorized; no friends. Validate actual refresh and quota. Stop for review.
4. Overview: real/mock current snapshot, freshness, maintenance summary shell, recent events, actions, no duplicate timeline; no fake graphs.
5. Maintenance + History: canonical events, expenses, work items, custom schedules, Action Items, CBS, attachment foundation, lists/details, import draft review. Notification logic unit tests.
6. Wheels & Tires: sets, usage periods, switch and history, unknown coverage.
7. Fuel: manual log/receipt, candidates/dedup, consumption, provider price adapter and logo fallbacks.
8. Statistics: coverage-aware mileage, heatmap, cost and ownership filters, category drilldown, no fabricated totals.
9. Mods/Track: flexible fields, linked action/event, setup snapshot, optional lap times and authorized map assets.
10. Factory/Gallery: original source/SA codes, permitted image, private gallery, quota, photo optimization, albums, external videos.
11. Settings: account/garage/connection/preferences, notifications outbox, guest links, exports, admin metadata and quotas, deletion, PWA shell/manifest.
12. Hardening/deploy: integration/E2E, security review, backup restore, performance checks, choose provider/domain, deployment with user approval, owner pilot.
13. Friends beta: manual invites max10, observe budget and isolation; connected friends only after BMW authorization/legal review. Future product requires privacy/legal/commercial pricing, support, terms, trademark review, billing and scale based on usage; native app optional.

Definition of done each: tests pass and reported, user reviews UI/behavior, migration and data impact documented, no secrets, no invented data, code small and maintainable, docs updated, commit/PR. Do not leap ahead. CI and repo setup in milestone 1; this package not compiled application.

First Codex prompt: Read AGENTS.md, README and docs/ROADMAP.md, docs/DESIGN_SYSTEM.md, UI_SPECIFICATION and PROJECT_SPEC. Implement milestone 1 only. First inspect local tools and package compatibility, propose concise plan; create pnpm workspace + Next.js shell and mock-only UI navigation. Do not connect BMW, deploy, add secrets, or use private/ data. Run lint, typecheck, unit tests and production build; report actual results and blockers, stop before milestone 2. Ask before changing agreed stack.

Handoff note: milestone 1 is approved to begin locally. The `docs/CODEX_START.md` prompt supersedes the shorter example above. Maintain `docs/PROGRESS.md`. The friend-connected beta includes the owner-assisted consent flow described in BMW_INTEGRATION, not a self-service wizard, and remains blocked until provider approval. Manual beta may be considered after security tests.
