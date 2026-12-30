# GitHub

The repository `karljoepere/MBoard` is **public**. Everything that is pushed can be read by anyone, and stays readable in the history even if it is removed later.

## Never commit

- Real invoices, documents, photos, exports, backups or import files; the ignored `private/` folder is the place for them.
- Environment files, passwords, keys, tokens, raw BMW data or logs.
- Server addresses, storage or check identifiers, and notes from security reviews that describe something still open.

`.gitignore` covers the usual names, but it isn't a guarantee. Look at the list of files before every commit:

```powershell
git status --short
git diff --cached --stat
```

If a secret was pushed, replace it at its provider first; removing the commit isn't enough.

## A new checkout

```powershell
git clone https://github.com/karljoepere/MBoard.git
```

Then follow [LOCAL_DEVELOPMENT.md](LOCAL_DEVELOPMENT.md). Use Git Credential Manager's browser sign-in if Git asks, and set your Git email to GitHub's noreply address if your own shouldn't be public.

## Working with branches

- One approved task per branch, a pull request to `main`, and a merge only after CI is green and the owner agrees. No force pushes to shared branches.
- CI (`.github/workflows/ci.yml`) runs the checks and the browser tests; "Images" publishes the containers for a `v*` tag ([DEPLOYMENT.md](DEPLOYMENT.md)). Merging alone deploys nothing.
- Dependabot opens pull requests for updates ("Every month: updates" in [DEPLOYMENT.md](DEPLOYMENT.md)).
- No licence has been chosen; the source is public to read, with all rights reserved.
