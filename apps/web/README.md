# @mboard/web

The website: Next.js App Router pages, Better Auth (`/api/auth`) and the internal API (`/api/v1`).

- `app/`: pages and route handlers; `components/`: the user interface; `lib/client/`: code for the browser.
- `lib/server/`: sessions, validation and the services. Every route takes the owner from the session, never from the request.
- `e2e/`: Playwright tests; `scripts/`: the first administrator, the history import and the storage check.

Business rules belong in `@mboard/domain`, database access in `@mboard/db`. See [docs/API.md](../../docs/API.md) and [docs/UI_SPECIFICATION.md](../../docs/UI_SPECIFICATION.md); the project's current state is in [docs/PROGRESS.md](../../docs/PROGRESS.md).
