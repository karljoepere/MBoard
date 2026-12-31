# ADR-028 — Email reminders

Status: accepted (Milestone 12d, merged through PR #24, `v0.15.0`). Owner decisions of 21 and 26 Dec 2026.

## Decision

The worker sends each user at most **one email a day, at or after 08:00 Europe/Tallinn, and only when there is something to say**. It covers the user's own maintenance schedules, open issues and tasks with a deadline, and a BMW connection that needs a new sign-in. Each reminder is sent once. Settings › Account has a switch per type (all on by default) and a preview. Not included: push, SMS, BMW CBS or factory service data, tire-season emails, and any change to how due status is calculated.

## What triggers a reminder

The rules are pure functions in `packages/domain/src/reminders.ts`. Maintenance uses the app's own due calculation, so the email and the app always agree.

| Kind | Sent when | Cycle key (a new value starts new reminders) |
| --- | --- | --- |
| `maintenance_approaching` | the schedule is "approaching" (within 1,000 km or 30 days) | `km:<next due km or ->\|on:<next due date or ->` |
| `maintenance_due` | the schedule is due or overdue | the same |
| `deadline_approaching` | 7 days or fewer before the deadline, not on the day | `on:<deadline>` |
| `deadline_due` | on the deadline, or later if it was never sent | `on:<deadline>` |
| `bmw_reauthorization` | the connection is in `reauthorization_required` | `state:<state version>\|token:<token version>` |
| `bmw_reauthorization_followup` | still in that state 3 days after the first reminder | the same |

- Distance uses the newest accepted odometer reading. A schedule with unknown status gets no email.
- When both thresholds have passed, only "due" is sent. Once "due" was sent, no "coming up" follows in that cycle, even if a corrected odometer moves the schedule back.
- Logging the work, changing the baseline or changing the interval moves the next due point and so starts a cycle; new odometer readings don't. One interval edit causes at most one extra email.
- Moving a deadline back to a date that was already reminded about sends nothing again.
- **First run:** items already due get their "due" line, items already approaching their "coming up" line, once, in the first email. Nothing is backdated.

## Schedule and catch-up

`apps/worker/src/reminders.ts` looks every minute and runs only when the local time in Tallinn is 08:00 or later, computed from the time zone, so daylight saving needs no special case. If the worker was down at 08:00, it runs at the next opportunity **the same day**. A day that has passed is never sent; what it would have said and is still true goes into the next day's email. After an internal error the loop waits 15 minutes.

## One email per day: the claim

`reminder_digests` has one row per user and day (unique). In **one transaction, before anything is sent**, the worker claims the day, evaluates the rules and writes the sent-reminder records. An advisory lock per user and the unique row keep several workers, or a restart, from sending twice. The records are unique on (user, kind, subject, cycle key).

## Failed and uncertain deliveries

As with M3's uncertain BMW requests, a request that may have succeeded is never blindly repeated.

- **Refused** (a 4xx answer including 429, or no connection was ever made): nothing was sent. The day becomes `failed` and its records are deleted. The worker tries again after 15, 30, 60, 120 and 240 minutes, at most six attempts a day, each with a new delivery key. If the whole day fails, the next day's email picks the reminders up.
- **Uncertain** (a timeout, a broken connection, a 5xx answer, or a crash after claiming): the email may have gone out, so the records stay. The worker repeats it only on the same day and with the **same Resend idempotency key**; Resend doesn't send a second email for a key used in the last 24 hours. The repeat holds only what the first attempt said and is still true. If Resend answers that the key was used with another body (`409 invalid_idempotent_request`), the first attempt arrived and the day counts as sent. It is never repeated on another day.

The cost is deliberate: if an uncertain email never arrived and its repeats fail too, those reminders are lost. The app still shows the work as due.

## Switches

- `reminder_preferences` is a table of its own, not columns on `user_profiles`, because that table has no row-level security. No row means all on.
- Turning a type off stops it from the next run. Turning it on again marks what was triggered meanwhile as handled, without an email, so only future thresholds are reported. This happens only if a daily run time passed while it was off; a quick off and on changes nothing.
- Recipients have application access and a verified email address. Archived vehicles are left out.

- Since M12i (ADR-033) the "BMW connection" switch shows only when the account has a BMW connection in any state. The preference isn't changed when it is hidden: it stays on, so reminders work from the moment someone connects. The API always has all three.

## The email

Plain text and simple HTML without images or tracking. The subject has the number of reminders and the vehicle's name. Lines name the work or the task's title and its date or distance; they never include a VIN, registration number, cost or token. Links go to app pages that need a sign-in. There is **no unsubscribe link**: one would need a token that works without signing in, and the switches are one sign-in away.

"Send me a preview" sends the user's own digest as it looks today to their own address, at most 3 a day, and records nothing about the reminders in it.

## Rights and logging

- Forced row-level security with the owner policy on all three tables. The worker role can't read them, or vehicles, schedules and tasks, for this job: it may only execute four `SECURITY DEFINER` functions, hardened as in `0019`. The web role reads and changes preferences, reads records and may add records only without a digest (the switch rule above). PUBLIC has nothing.
- The worker now receives `APP_BASE_URL` and the `EMAIL_*` settings, and in production refuses to start if they are missing or wrong, like the web. Web and worker share one Resend adapter in `packages/integrations/src/email`. Logs hold event names and status codes only.
- The export includes the preferences. It leaves out digests and sent records, which are the app's own bookkeeping.
- `MBOARD_REMINDERS=off` in `.env.production` stops the job without a code change. It is optional; the default is on.

## Known limits

- Restoring a backup from earlier the same day loses that day's claim, so a second email could go out. Set `MBOARD_REMINDERS=off` first when restoring after 08:00.
- `/maintenance` shows the selected vehicle. A link to another vehicle's task shows a note instead of the task.
- The worker role may insert into `development_emails` in production too. The capture code refuses to run there, so nothing is written.

## Consequences

- The worker needs outbound HTTPS to Resend and the Resend key.
- A new reminder type needs a kind, a cycle key, a line text and, if it should be separate, a switch.
