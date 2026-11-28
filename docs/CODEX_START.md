# Historical Milestone 1 Codex bootstrap prompt

> **Obsolete for current development.** This file records the original Milestone 1 bootstrap prompt. M0–M3 are now approved and merged. Do not execute the prompt below against the current application. Start from `docs/HANDOFF.md`, root `AGENTS.md`, and the current owner-approved task.

```text
You are helping me build MBoard, a private BMW ownership dashboard. This folder contains a detailed approved planning handoff, not an existing working application.

Read AGENTS.md first, then README.md, docs/PROJECT_SPEC.md, docs/ROADMAP.md, docs/ARCHITECTURE.md, docs/DESIGN_SYSTEM.md, docs/UI_SPECIFICATION.md, docs/DECISIONS_AND_OPEN_QUESTIONS.md, docs/WORKFLOWS.md, docs/TESTING.md and docs/PROGRESS.md. Read all remaining specifications before making decisions that affect later milestones. Inspect the 11 images in design/mockups as visual references (text specifications override any inconsistent image content). Do not use any private/ files, actual owner records, credentials, or external network APIs for milestone 1.

Implement milestone 1 only: inspect installed Node, Git, pnpm and editor environment first. Choose current compatible stable versions, pin them and document choices. Initialize pnpm workspace, Next.js App Router web app, strict TypeScript, shared package boundaries, Tailwind/shadcn theme, accessible reusable components, desktop sidebar, responsive mobile navigation and quick action entry point, 11 routes with honest empty/placeholder states (no Diagnostics), a fictional mock Overview, and foundational automated checks. Set up lint, formatting, typecheck, unit test and production build scripts; add a minimal CI workflow if appropriate. Create a mock data provider/contract boundary but no live BMW requests, database/auth implementation, deployment, paid services or owner data import. Do not pretend placeholder actions work. No package or architectural substitution without explaining a blocker first.

Before editing, summarize your plan and verify the current git branch. Keep changes in a feature branch (feat/bootstrap) rather than pushing directly to main. Run checks actually available in this environment, including lint, typecheck, unit tests and production build. If the browser can be used, verify desktop and phone layouts; otherwise provide exact manual steps. Update README run commands and docs/PROGRESS.md with real results and open blockers. Return a concise review summary and stop before milestone 2. I will review functionality, UI and code before approving the next milestone. Do not push, merge or deploy without my approval.
```

For subsequent sessions: read AGENTS, ROADMAP, PROGRESS, relevant module specs; identify approved milestone, inspect git status, run prior checks, implement only the requested milestone, update docs/progress, report actual tests and stop for review. Avoid reading private sources until explicitly asked to review/import them locally in milestone 5 or later.
