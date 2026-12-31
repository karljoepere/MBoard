# @mboard/worker

The long-running worker, a process of its own beside the website.

- BMW CarData: token refresh, REST snapshots, the MQTT stream and the deterministic mock (`bmw-tokens.ts`, `bmw-stream.ts`).
- Reminder emails once a day (`reminders.ts`), the data alarm (`data-alarm.ts`) and the heartbeat (`heartbeat.ts`).
- `ops/`: the commands of the operations image, such as checks after a restore.

It signs in to PostgreSQL with its own role, which has only the rights it needs. With the default settings it uses the mock and contacts nobody. See [docs/BMW_INTEGRATION.md](../../docs/BMW_INTEGRATION.md) and [docs/DEPLOYMENT.md](../../docs/DEPLOYMENT.md); the project's current state is in [docs/PROGRESS.md](../../docs/PROGRESS.md).
