# ADR-024 — Settings: section pages, data export, permanent vehicle deletion, administration, PWA basics

Date: 2026-12-11
Status: Accepted with the Milestone 11a implementation (owner decisions of 11 Dec 2026); pending owner review

## Context

ROADMAP item 11 bundled the Settings pages, notifications and email, guest links, exports, deletion, administration and the PWA shell. Until now Settings was one long page (garage, BMW CarData, sessions, invitations) with a "Deferred settings" card. Vehicles could only be archived, the owner's data could not be taken out of MBoard, and the app had no icon.

## Decisions (owner, 11 Dec 2026)

1. **Item 11 is split.** M11a (this) and M11b (guest links). Email reminders move to M12: they need a real email provider and the hosted worker, and only development email capture exists (production is fail-closed). Two-factor sign-in moves to M12. Account deletion and raising one user's quota wait for the friends beta. There is no Appearance section: dark, English, metric, EUR and Europe/Tallinn are fixed for now.
2. **One page per Settings section.** From 1024 px `/settings` shows the section list beside Account (at first from 768 px, but there the app's sidebar and the list together left a section only about 288 px); below that, on phones and tablets, it is a list with a grey subtitle per section, and each section is its own page with a "‹ Settings" link. Reason: the single page had become too long, above all on phones.
3. **Change password in Settings**, through Better Auth's own endpoint.
4. **Export: one ZIP of everything.** No PDF report.
5. **Permanent deletion of archived vehicles only**, with the model typed as confirmation.
6. **App icon:** the three slanted brand stripes on the app background; the name under it is "MBoard". Amended after the owner's UI test of the same day: the **browser tab's** icon is the stripes alone, transparent (see "PWA basics").

## Implementation decisions

### Change password

`POST /api/auth/change-password` of the pinned `better-auth@1.7.27` checks the current password, hashes the new one and renews the session; MBoard never hashes or compares a password itself. A server hook forces `revokeOtherSessions: true` whatever the caller sends, and an after-hook writes `account.password_changed` (no secrets). A failed audit write is logged and does not turn a completed change into an error. The endpoint needs a session but not a fresh one in this version, because it asks for the current password; if a later version does, the dialog shows the session list's guidance. Better Auth limits the path to three requests per ten seconds.

### Export

- **One snapshot, then the stream.** All rows are read in one read-only `REPEATABLE READ` transaction under the owner's RLS context, which ends before the first byte is sent. A file deleted in between is skipped and listed in `manifest.json` (`missingFiles`). Text entries are built in memory; stored files are streamed one at a time, so memory does not grow with the files.
- **Named fields only.** The read lists every exported column; storage keys travel beside the plan and never inside an entry's content. Not exported: credentials, session and invitation data, checksums, idempotency keys, raw BMW payloads, telemetry sample history, sync runs, availability records, connection error codes, the BMW-side VIN and container id, and gallery thumbnails.
- **One export per owner** in this process (`429 export_in_progress`). The slot is freed when the stream closes: at its end, on an error, or when the client goes away.
- **How the page knows the download started.** A download link gives the page no event, so the link carries a random token and the response sets a one-minute, non-HttpOnly cookie with that token and the outcome. It holds nothing else.
- **The audit row** is written when the export has been prepared (counts and source bytes only), so an aborted download is recorded too.
- **Dependency `yazl@3.3.1`** (development types `@types/yazl@3.3.1`), pinned exactly: the newest stable version clearing the package-age policy; MIT; streaming; stores or deflates per entry; switches to Zip64 by itself; one dependency without dependencies of its own (`buffer-crc32`). `archiver` was not chosen: it does the same here with a much larger dependency tree (glob, tar and stream helpers) that MBoard would not use.

### Permanent deletion

- **A SECURITY DEFINER function instead of new grants.** The web role has no DELETE on `vehicles` or `odometer_readings` by design. Granting it would let any defect in the web process delete vehicles and odometer history; `delete_archived_vehicle(uuid)` can do exactly one thing. It is owned by the migration owner, fixes its `search_path`, qualifies every name, is executable by the web roles only, and takes the owner only from the transaction-local `mboard.owner_id`. It locks the vehicle, re-checks owner, archive state and BMW history, deletes every child table explicitly in dependency order, and returns the storage keys.
- **A forgotten table fails the deletion.** The foreign keys to `vehicles` are RESTRICT, so a table the function does not know aborts the whole transaction. A test enumerates every such table from `pg_catalog` and fails until a new one is covered.
- **Files after the commit** (the M5b pattern). The owner's advisory locks are taken in the established order first, so a racing upload either finishes before the deletion and is deleted with it, or is refused.
- **BMW history refuses** (`409 vehicle_bmw_linked`): removing it touches worker-owned tables and the VIN lock, which needs its own design.
- **`audit_records` are kept**; `vehicle.deleted` records counts only.
- **API change.** `DELETE /api/v1/vehicles/{vehicleId}` now deletes permanently and needs `{ confirmModel }`; archiving moved to `POST …/archive`. An old-style DELETE without a body answers `400` and changes nothing.

### Administration

Administrators see accounts (email, role, status, dates), storage sums and real health values. They never see another owner's vehicles, records or file names. Storage sums come from a second function, `storage_usage_by_owner()`, which returns sums only. A third, `latest_applied_migration()`, returns one number, because the web role has no access to the migrator's schema. Members get the ordinary not-found page and `404`. What is not known is said: backups "Not configured", email "Development capture"; the worker's state is not shown at all.

### Session names

The session list shows "Chrome on Windows" instead of the raw user-agent string (owner's UI test). `clientLabel` in `packages/domain` is a short list of patterns, not a parser package: a wrong guess costs nothing, because the name is never used for a decision.

### PWA basics

A manifest, icons generated from one SVG by `pnpm icons` (the already installed Sharp) and Apple metadata. **No service worker and no offline caching:** every page is private and changes often, and a cache would keep private data on the device after sign-out.

Two variants of the icon, both written by `pnpm icons` from the one SVG:

- **Tab icons transparent** (`favicon.ico`, `icon.svg`): the dark tile was a visible square on the browser's tab strip and left the stripes less room. Without it they fill nearly the whole width.
- **App icons on the dark tile** (`icon-192.png`, `icon-512.png`, `icon-maskable-512.png`, `apple-touch-icon.png`): iOS fills transparency with black, and a maskable icon needs a full background because the system cuts its own shape out of it.

## Deferred (recorded, with reasons)

- Guest links — M11b.
- Email reminders, notification outbox and email provider; two-factor sign-in; worker heartbeat and status — M12 (hosting).
- Account deletion and per-user quota raising — friends beta.
- Appearance settings — fixed for now (owner).
- Deleting BMW-linked vehicles and their telemetry — touches worker-owned tables and the VIN lock.
- PDF report, changing the email address, service worker/offline, restoring from an export — not needed for the first version.

## Consequences

- One additive migration (`0019`: three functions, no table, column or row change) and one small dependency.
- Every new table that belongs to a vehicle must be added to `delete_archived_vehicle` (a new migration), the export and the test fixture; the coverage test says so.
- The owner's own vehicles with BMW history can't be deleted permanently yet.
- Installing the app on a phone needs HTTPS and is verified in M12.
