# @mboard/db

The PostgreSQL schema (Drizzle), its migrations and the repositories.

- `src/schema.ts` and `migrations/`: a schema change is always a new migration; an applied one is never edited. CI checks that both match.
- `src/*-repository.ts` and `src/repositories.ts`: every query runs in the owner's context; forced row-level security repeats the check in the database.
- `src/cli/`: migrate, provision the worker's login, seed, reset the test database and the upgrade checks.

Integration tests use only the guarded `mboard_test` database. See [docs/DATABASE_SCHEMA.md](../../docs/DATABASE_SCHEMA.md); the project's current state is in [docs/PROGRESS.md](../../docs/PROGRESS.md).
