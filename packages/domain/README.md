# @mboard/domain

The business rules and services, independent of Next.js and the database: maintenance schedules, odometer readings, tires, fuel, expenses, modifications, factory data, gallery, guest links, reminders and the export.

Services check the signed-in person and call repositories through interfaces; most rules are pure functions with unit tests beside them. Distances are whole kilometres, money is euro cents, times are UTC, and an unknown value is `null`, never zero. See [docs/BUSINESS_LOGIC.md](../../docs/BUSINESS_LOGIC.md); the project's current state is in [docs/PROGRESS.md](../../docs/PROGRESS.md).
