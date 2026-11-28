# Interaction and implementation contracts

These are flows, not a mandate to implement all of them at once. Follow milestones. Every mutation has pending/success/error states, validates server-side, has retry/duplicate handling and accessible controls. Route changes preserve selected vehicle; if no accessible vehicle show add/manual state. Use standard date/number controls and make optional fields genuinely optional. No unsupported button should appear to work.

Implementation status and agent continuation live in `docs/HANDOFF.md` and `docs/PROGRESS.md`. These product flows do not authorize future milestone work by themselves.

## Overview and navigation
Desktop sidebar all 11 routes; selected page and vehicle; connection and last successful sync separate from last vehicle update. Mobile bottom nav Overview/Maintenance/+ /History/More, accessible More drawer for remaining routes. + opens menu with log maintenance, refuel, tire switch, expense, action item, photo. Actions route to reusable forms/dialogs. Demo only during bootstrap; do not show mock live data outside demo. Real no-data cards show reason/time/next relevant action.

## Service workflow
Select Log maintenance -> date + last known odometer (timestamp, editable) -> multiple performed items, notes/workshop, part lines, invoice attachment and amount (unknown allowed) -> review -> single transactional event/expense + explicit matched work items -> update only applicable schedules -> History links to same event. Optional close linked Action Item. User can correct record; recalc schedules and derived statistics; audit. Quote/draft never resets schedule. Edit interval confirms next due and handles notification cycle without repeat spam. Maintenance list sorts by actual earliest due; if baseline unknown, show missing data and request input. CBS shown separately.

## History and expenses
Search/filter event list; select row -> details/costs/attachments -> edit or export. Expense category drill-down uses canonical rows; invoices may contain allocations, never double count. Document list links back to event; no unrelated thumbnails. Record a separate expense if no event required; can link later. Attachments uploaded once and reused by authorized reference. Explicit scope/precision/date displayed. Default hide refuel events, show via filter.

## Tire switch
Choose current and target set (or create), effective time and odo; show last measurement time, allow correction. Confirm in one transaction closing previous open usage and opening new. Handle stale/conflict with refresh, not duplicate periods. Current set mileage auto derived with known baseline; unknown coverage displayed. Archive unused/sold sets. Track day optional link and recorded track km subset.

## Refuel
Manual quick form uses date, latest known odo, liters, actual price/total, chain, grade, full tank flag, optional receipt. Fuel type constrains compatible choices; 98 default for gasoline M. Use actual purchase price (discounts), public price suggestion optional and clearly dated. If pending auto candidate likely match, prompt confirm/edit instead of create duplicate. Manual-first detection links evidence to existing record; auto-first confirmation creates one canonical event/expense. Ambiguous matches shown for review. Dismissed candidates do not reappear from replay. Stats count only confirmed rows; full-to-full calculation requires sufficient coverage.

## Modifications and track days
Mod select category -> name, common optional fields -> suggestions/custom label/value fields, no mandatory category-specific schema -> install status/date/km/cost/docs -> record event and expense once. Replace/remove retains history; planned item linked to Action Items, not standalone wishlist. Track date/circuit/layout required as applicable, all timing/setup/expenses optional; show Not recorded if no lap. User can attach timing report or manually enter best/laps, no automatic timing assumed. Snapshot actual known setup (verify past events). Use one canonical circuit for aliases and distinct layout identifiers. Track map is optional rights-cleared asset, otherwise flag icon. Avoid duplicating refuel/maintenance expenses.

## Factory and gallery
Factory original data separate from current mods, searchable SA codes, source/precision, attach original build sheet privately. Unknown fields not guessed. Gallery upload selected photos, validate/resize, reserve and reconcile per-user quota, show progress, select album optional, set cover. Albums are references. Delete album not files by default; global photo deletion explicitly checks links. Video add URL, allowed providers metadata/fallback, no blobs. User can choose existing photo as thumbnail, no third-party network in guest page without reviewed policy.

## Settings and onboarding
Invite-only account; invitee verifies own email, selects manual vehicle. Owner personal BMW setup uses device flow and own browser authorization, scoped mapping and encrypted tokens. Admin-assisted friend flow only after provider approval: short-lived user-bound request, friend authorizes directly; admin sees status, not secrets. Settings sync/reconnect/disconnect with rate limiting and explicit errors. Reminders sent by scheduler/outbox, no browser dependence. Sharing choose vehicle + fields + expiry, confirm sensitive data, high entropy hashed link, revoke; guest read-only and no hidden direct file access. Export user-authorized subset; account/vehicle deletion confirmation and defined backup retention. Admin invites/quotas/health only. No subscription UI in MVP.
