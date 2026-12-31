# MBoard

**YOUR M. IN FOCUS.** A personal, invite-only web app for everything about owning a BMW: maintenance, history, tires, fuel, costs, modifications, photos and, for the owner's own car, live values from BMW CarData.

> Personal project, not affiliated with or endorsed by BMW AG.

## About this project

MBoard keeps one car's whole ownership in one private place. It is built for its owner's own car first and designed for a handful of invited people; there is no public registration. The source is public, but MBoard isn't a product or a hosted service.

What it does:

- **Maintenance and history:** schedules by distance and time, service events, issues and tasks, invoices and photos, and email reminders.
- **Wheels & Tires, Fuel, Expenses, Modifications:** each record is entered once, and every total comes from the same expenses.
- **Factory Specification and Gallery:** how the car left the factory, and private photos and albums.
- **Sharing:** read-only links for a buyer or a friend, with an expiry and a choice of what they show.
- **Works without a connected car.** Every page works with an odometer that is entered by hand; BMW CarData is optional.

Two rules shape the whole app: **unknown is never zero**, and every value shows where it came from and how old it is.

It is built in small milestones, mostly with AI coding agents, each with a written specification, automated tests and a review. The documents under [docs/](docs/) are the working documents of that process.

## Stack

- TypeScript, Next.js (App Router), React and Tailwind CSS
- PostgreSQL with Drizzle ORM; row-level security separates the owners in the database itself
- Better Auth: invitations, sessions and two-factor sign-in
- A separate Node.js worker for BMW CarData (REST and MQTT) and reminder emails
- Vitest and Playwright; Docker Compose with Caddy in production

| Folder | What it is |
| --- | --- |
| [apps/web](apps/web) | The website and its internal API |
| [apps/worker](apps/worker) | The long-running worker |
| [packages/domain](packages/domain) | Business rules, independent of the framework |
| [packages/db](packages/db) | Database schema, migrations and repositories |
| [packages/integrations](packages/integrations) | BMW, email, files and encryption |
| [infra](infra) | Local and production containers, backups and smoke tests |

## Run it locally

You need Node.js 24, pnpm 12.23.0 and Docker with Docker Compose.

```shell
pnpm install --frozen-lockfile
pnpm db:setup       # writes local settings with generated secrets
pnpm db:up          # starts PostgreSQL on this computer only
pnpm db:migrate
pnpm dev            # http://localhost:3000
```

Create the first account as described in [Local development](docs/LOCAL_DEVELOPMENT.md), which also has the worker, the tests and Windows notes. BMW CarData runs as a simulation by default; nothing contacts BMW.

## Documentation

- [Status and session logs](docs/PROGRESS.md) and the [roadmap](docs/ROADMAP.md)
- [Product specification](docs/PROJECT_SPEC.md), [user interface](docs/UI_SPECIFICATION.md) and [business rules](docs/BUSINESS_LOGIC.md)
- [Architecture](docs/ARCHITECTURE.md), [database](docs/DATABASE_SCHEMA.md), [API](docs/API.md) and [decision records](docs/adr)
- [Security](docs/SECURITY.md), [tests](docs/TESTING.md) and [deployment](docs/DEPLOYMENT.md)
- For a new developer or coding agent: [start here](docs/HANDOFF.md)

## Licence and notices

No licence has been chosen, so all rights are reserved. Third-party data and its licences are in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md). BMW and M are trademarks of BMW AG; they are used here only to say which cars the app is for.
