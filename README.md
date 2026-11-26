# MBoard — YOUR M. IN FOCUS.

Private, invite-only BMW ownership dashboard. Milestone 1 bootstrap is implemented on `feat/bootstrap` and awaiting owner review. The application is a local, mock-only shell: it has no authentication, database, live BMW connection, uploads, deployment, or real owner data.

## Local development

Prerequisites: Node.js 24.x and pnpm 12.23.0. Docker is not required for Milestone 1.

```powershell
pnpm.cmd install --frozen-lockfile
pnpm.cmd dev
```

Open http://localhost:3000. The Overview uses deterministic fictional data; the other ten approved routes are explicit milestone placeholders.

Run the required checks from the repository root:

```powershell
pnpm.cmd format:check
pnpm.cmd lint
pnpm.cmd typecheck
pnpm.cmd test:unit
pnpm.cmd build
pnpm.cmd exec playwright install chromium
pnpm.cmd test:e2e
```

To use an installed Chrome browser instead of downloading Playwright Chromium on Windows:

```powershell
$env:PLAYWRIGHT_CHANNEL = "chrome"
pnpm.cmd test:e2e
Remove-Item Env:PLAYWRIGHT_CHANNEL
```

## Start here
1. Read `AGENTS.md`, `docs/PROJECT_SPEC.md`, `docs/ROADMAP.md`, then the other specs. Decisions in these Markdown files override conflicting generated mockup content.
2. Review the Milestone 1 shell, responsive navigation, fictional Overview, diff, and test results before approving Milestone 2.
3. See `docs/GITHUB_SETUP.md` for a private repo, `docs/DEPLOYMENT.md` for later deployment and hosting assumptions.
4. Milestone 1 does not require an environment file. Copy `.env.example` only when a later approved milestone introduces configuration, and never commit populated secrets.
5. `design/mockups/` contains 11 visual references; `reference/bmw-cardata/` contains the working diagnostic script and synthetic redacted protocol fixtures. `seed-data/demo/` is deliberately fictional. A separately distributed private import ZIP contains the owner’s draft records, original source documents and redacted test evidence. Extract it locally only if desired; `private/` is gitignored. Do not copy it into a remote Codex/cloud environment or repository. Review before importing.

## Document map
- PROJECT_SPEC: scope and product decisions
- DESIGN_SYSTEM and UI_SPECIFICATION: visual tokens and page contracts
- ARCHITECTURE and DATABASE_SCHEMA: boundaries and logical schema
- BMW_INTEGRATION: tested protocol, limits, and rollout gate
- BUSINESS_LOGIC: calculations and invariants
- SECURITY: identity, tenancy, privacy and files
- TESTING: acceptance and edge cases
- DEPLOYMENT: VPS, backups, budgets and operation
- ROADMAP: ordered Codex tasks, definition of done
- GITHUB_SETUP: local commands, private remote

All pricing and external API limits must be rechecked before spending money or production use. BMW personal use was proven locally, not permission for shared hosting. No live credentials are supplied. No license grant for third-party branding/assets is implied.

## Handoff workflow
`docs/CODEX_START.md` records the original bootstrap instruction; `docs/DECISIONS_AND_OPEN_QUESTIONS.md` separates frozen scope from assumptions and blocked features. `docs/WORKFLOWS.md` defines user interaction sequences. `docs/PROGRESS.md` is the living implementation log. Milestone 1 uses a fictional demo only. No production tests, paid services, deployment, private import, database migration, or live provider connection has been performed.
