# GitHub setup (Windows PowerShell)

Extract MBoard folder to chosen local development directory, e.g. `$HOME\Projects\MBoard`. Open PowerShell there. Do not initialize in the prior `MBoard-Test` folder. Repo should be PRIVATE; no actual invoices, raw logs, owner import files or keys. Some design/spec examples retain non-identifying vehicle data; review before sharing. `private/` ignored. This is a planning package only, not yet runnable.

```powershell
cd "$HOME\Projects\MBoard"
git --version
git init -b main
git status --short --ignored
git add .
git diff --cached --stat
git diff --cached --name-only
# confirm no private/ or secrets included
git commit -m "docs: initial MBoard project specification"
```

If Git requests name/email, set local git config to your own GitHub display name and verified email or GitHub noreply address. Never copy secrets from prior scripts/logs.

## Option A: GitHub CLI (if installed)
```powershell
gh --version
gh auth login
gh repo create MBoard --private --source=. --remote=origin --push
git remote -v
gh repo view --web
```
If repo already exists, do not create again; connect existing empty remote. No force pushes. If `gh` unavailable use GitHub website option below; no installation required for browser flow except Git itself.

## Option B: website
Create new private repository named MBoard at https://github.com/new, no README/.gitignore/license (local files exist). Copy HTTPS URL from GitHub. Then:
```powershell
git remote add origin https://github.com/YOUR-USERNAME/MBoard.git
git push -u origin main
```
Use Git Credential Manager browser auth if prompted; never paste token into chat. Confirm repo private and verify file list. `code .` opens VS Code if command available; otherwise File > Open Folder. Use branch `feat/bootstrap` for first milestone; review diff, PR to main. Enable branch protection if available, CI checks once implemented. No automatic deployment. Private repo still not safe place for secrets or actual personal records. Do not push this ZIP wholesale; extract first and inspect git status. No license chosen yet (private project); choose licensing before public release.

## Handoff-specific note
The connected GitHub account is reachable, but no accessible `MBoard` repository was found (exact lookup returned 404). The integration can work with existing repositories but does not expose a create-repository action. Create the private repository via GitHub CLI or browser as above. If you connect repositories selectively, grant MBoard access after creating it. Verify the destination account/repository and visibility before pushing. The main ZIP has no `private/` files; the second ZIP is optional and must remain local. On Windows, download both to Downloads; extract the main ZIP to `$HOME\Projects` (it contains a top-level `MBoard` directory), then open `$HOME\Projects\MBoard`. Extract the private ZIP to the same parent only when ready for local data import. Do not add a remote with a placeholder username or run a second `git init` on an existing repo. After initial commit and push, `git switch -c feat/bootstrap`. Start Codex with `docs/CODEX_START.md` and only milestone 1. Do not run any automatic deploy.
