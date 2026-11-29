# Roadmap — execute one milestone at a time

Current status (2026-11-29): M0–M4 are approved and merged (M4 through PR #5; the line-ending chore through PR #6); the current `main` baseline is `710e2db`. M5a — Maintenance & History core is implemented on `feat/m5a-maintenance-history` and awaits owner review. See `docs/HANDOFF.md` for the verified baseline and continuation workflow.

0. Planning: current package, user reviews architecture, private repo; no deploy. Resolve external terms before connected friends. Check design logo/track assets. Mark actual data imports as draft.
1. Bootstrap: pnpm workspaces, Node LTS, Next.js shell, strict TS, Tailwind/shadcn theme, mobile bottom nav, all routes with explicit placeholder states, mock data, lint/typecheck/test/build. No real data/auth yet; private local. Acceptance: 11 routes, no Diagnostics, desktop/mobile shell matches references, CI reproducible, README commands. Stop for review.
2. Identity/database: Better Auth invite-only and sessions, profile/vehicle, scoped repos, migrations, manual odometer, demo seed, tenant tests. No real BMW. Add env validation and dev DB. Stop for review.
3. BMW mock then personal live adapter: descriptor registry, ingestion, latest/odometer, REST and MQTT, encrypted credentials/refresh, lease/backoff, sync health. Live test only owner authorized; no friends. Validate actual refresh and quota. Stop for review.
4. Overview: typed real/mock current snapshot (odometer, fuel with reported/estimated percentage, range, secondary 12 V battery), per-value age and connection health instead of a stale marker, disconnected history, manual-only presentation, working "Record odometer" quick action, visibility-gated refresh; no placeholder cards, duplicate timeline or fake graphs. M5/M6 and later add their own Overview sections from canonical data.
5. Maintenance + History, split by owner decision:
   - 5a. Maintenance & History core: name-only maintenance catalogue plus owner custom types, per-vehicle km/month schedules with an optional user-entered baseline, computed-on-read due status (no forecasts), completed service events with event-only odometer, work items, one-expense-per-payment expenses, Action Items, History timeline/filters/detail with recorded costs and unknown counts, Overview maintenance/action/recent-history sections, three quick actions, audited edit/delete, and the server-enforced VIN lock/correction policy. No attachments, CBS UI or reminders.
   - 5b. Private file storage and attachments on events, expenses and action items, then the owner-authorized guided import of the real service history (draft review, provenance, no guessed fields).
   - BMW CBS presentation is deferred until descriptor data is verified; reminder delivery (email/outbox) is M11 and consumes the computed due status.
6. Wheels & Tires: sets, usage periods, switch and history, unknown coverage.
7. Fuel: manual log/receipt, candidates/dedup, consumption, provider price adapter and logo fallbacks.
8. Statistics: coverage-aware mileage, heatmap, cost and ownership filters, category drilldown, no fabricated totals.
9. Mods/Track: flexible fields, linked action/event, setup snapshot, optional lap times and authorized map assets.
10. Factory/Gallery: original source/SA codes, permitted image, private gallery, quota, photo optimization, albums, external videos.
11. Settings: account/garage/connection/preferences, notifications outbox, guest links, exports, admin metadata and quotas, deletion, PWA shell/manifest.
12. Hardening/deploy: integration/E2E, security review, backup restore, performance checks, choose provider/domain, deployment with user approval, owner pilot.
13. Friends beta: manual invites max10, observe budget and isolation; connected friends only after BMW authorization/legal review. Future product requires privacy/legal/commercial pricing, support, terms, trademark review, billing and scale based on usage; native app optional.

Definition of done each: tests pass and reported, user reviews UI/behavior, migration and data impact documented, no secrets, no invented data, code small and maintainable, docs updated, commit/PR. Do not leap ahead. CI and repo setup in milestone 1; this package not compiled application.

Historical bootstrap prompts are retained in `docs/CODEX_START.md` only as project history and must not be executed against the current application. New sessions start from `docs/HANDOFF.md`. The friend-connected beta includes the owner-assisted consent flow described in BMW_INTEGRATION, not a self-service wizard, and remains blocked until provider approval. Manual beta may be considered only after the applicable security milestones.
