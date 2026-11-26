# MBoard — YOUR M. IN FOCUS.

Private, invite-only BMW ownership dashboard. Planning handoff v1.0, 2026-11-26. **No application has been implemented yet.** The directories describe the intended repository, not a working scaffold. Start local; no hosting purchase needed.

## Start here
1. Read `AGENTS.md`, `docs/PROJECT_SPEC.md`, `docs/ROADMAP.md`, then the other specs. Decisions in these Markdown files override conflicting generated mockup content.
2. Open this root in VS Code; use Codex to implement milestone 1 only. Review the diff and tests, then commit. Do not start all pages at once.
3. See `docs/GITHUB_SETUP.md` for a private repo, `docs/DEPLOYMENT.md` for later deployment and hosting assumptions.
4. Copy `.env.example` to `.env.local` only after scaffolding; populate locally. Never commit secrets, raw invoices, identifiers or real owner data.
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
`docs/CODEX_START.md` is the ready-to-paste first instruction; `docs/DECISIONS_AND_OPEN_QUESTIONS.md` separates frozen scope from assumptions and blocked features. `docs/WORKFLOWS.md` defines user interaction sequences. `docs/PROGRESS.md` is a living checklist: Codex updates it after each reviewed milestone. Start with a fictional demo tenant only. No packages installed, application scaffold generated, tests run against production, server purchased or remote repository created by this planning package. The private import is a draft, not a production seed or migration.
