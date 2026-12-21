# AGENTS.md — shared engineering contract

MBoard is a private BMW ownership dashboard, built for one owner first and architected for 5–10 invited users. The owner is the final decision-maker. Follow the approved specifications in `docs/`, read `docs/HANDOFF.md`, `docs/ROADMAP.md`, and `docs/PROGRESS.md` before implementation, and work on one explicitly approved milestone per branch/PR. Ask before changing product scope, dependencies, or architecture. Do not reopen accepted decisions without concrete evidence of a material inconsistency.

## Engineering contract

- Use strict TypeScript, Next.js App Router, pnpm workspaces, React, Tailwind, local shadcn-style components, Lucide, Recharts, and Motion only where useful. Keep the pinned Node/pnpm/dependency versions and lockfile unless an approved task requires a compatible change. PostgreSQL + Drizzle migrations, Zod boundaries, Better Auth, Vitest, Playwright, and the separate long-lived Node worker are established. No premature microservices, Redis, or Kubernetes.
- Keep domain logic server-side. `apps/web` and `apps/worker` use shared domain/repository boundaries. Keep `/api/v1` versioned but non-public by default. Storage and BMW providers are interfaces, not UI dependencies. Never expose browser secrets or trust a client-supplied owner ID.
- Enforce tenant and vehicle membership on every query, mutation, export, and asset request, including worker operations. Use owner-scoped repositories, transactions, database constraints, RLS/fencing where established, idempotency, and cross-tenant negative tests. Administrator status does not grant access to another owner's content.
- Store km, liters, EUR cents, and UTC timestamps; initially present local time in Europe/Tallinn. Unknown is not zero. Preserve provenance, precision, observation time, receipt time, and estimates versus observed values. Reject fabricated statistics or records. All financial totals derive from canonical expense rows.
- Manual ownership tracking is first-class. BMW mock mode is the safe default. Personal BMW mode is owner-only, local development or the owner's production server, disabled by default, explicit configuration, separate authorization for each live action. Hosted friend connections remain prohibited until the BMW/legal gate is cleared. No GPS, OBD, ECU, or other excluded telemetry.
- Keep credentials server-side and encrypted where designed. Never log tokens or raw provider payloads. Never commit or inspect `private/`, real environment files, credentials, auth logs, invoices, raw telemetry, backups, user uploads, or other owner data without specific authorization. Tests and CI make no external BMW requests by default.
- Preserve the accessible, keyboard-usable, responsive dark UI and approved eleven-page navigation. Mockups are visual references; text specifications and documented corrections take precedence. Do not present placeholders as working actions. No direct video uploads.
- Production remains gated on reviewed authentication, HTTPS/proxy topology, backup/restore, tenant isolation, privacy, and deployment work. Guest access must be read-only, scoped, expiring/revocable, and must not expose sensitive assets without an explicit grant.

## Working agreement

- Only one coding agent may modify the working tree at a time. Before changing anything, verify the actual branch, baseline, working tree, relevant specifications, latest progress, and applicable ADRs. Planning chat context is not a substitute for repository state.
- Implement only the approved task. Before edits, state the relevant specification and acceptance criteria. Stop and request owner direction before expanding scope, architecture, dependencies, migrations, external integrations, deployment, paid resources, or destructive operations.
- Preserve existing development data and applied migrations. Never reset the development database or remove persistent volumes for tests; guarded test-database resets only. Never rewrite an applied migration.
- Add regression tests for every changed business rule. Report commands actually run, failures, corrections, limitations, migration/data impact, and unverified behavior. Do not mark mockups, untested behavior, or partial foundations complete.
- Maintain `docs/PROGRESS.md` at meaningful checkpoints and update durable documentation/ADRs when decisions change. Keep commits small. Do not force-push, merge, deploy, purchase resources, or commit/push unless the owner explicitly authorizes that action.
- Never use shell commands, scripts, external tools, plugins, or subagents to bypass file, permission, privacy, or approval boundaries.

## Roles and continuation

- Claude web Project: primary product planning, architecture discussion, milestone specification, implementation prompt preparation, and review.
- Claude Code in VS Code: local implementation, tests, debugging, and documentation.
- ChatGPT: optional independent architecture/code review, especially for security-sensitive or technically complex work.
- Owner: scope approval, product decisions, live-provider actions, review, and final authorization.

Start from `docs/HANDOFF.md`. `docs/WORKFLOWS.md` defines product flows, and the relevant specification/ADR controls implementation details. Owner-assisted onboarding for friends is future and gated: each friend must authorize BMW themselves, and no administrator access may bypass provider terms or tenant isolation.
