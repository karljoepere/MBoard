@AGENTS.md

# Claude Code continuation

- Read `docs/HANDOFF.md`, `docs/PROGRESS.md`, `docs/ROADMAP.md`, and the relevant specifications before implementing a milestone.
- Verify actual Git state; do not rely on remembered context. Claude web and Claude Code are separate contexts, so planning discussions do not automatically reach this local session.
- Implement only explicitly approved scope. Keep documentation and progress checkpoints sufficient for another agent to resume interrupted work.
- Report actual test results, failures, corrections, limitations, and migration/data impact. Stop for owner review when the approved task is complete.
- Never inspect or upload private owner data or credentials without specific authorization, and never use shell commands to circumvent permission rules.
- Never initiate a live BMW request or authorization on the owner's behalf without explicit, separate authorization.
- Do not run `/init`; the repository already has a mature shared instruction hierarchy.
- Run shell commands from the repository root without a cd prefix; the shell already starts in the project directory. Avoid compound commands that change directory.
