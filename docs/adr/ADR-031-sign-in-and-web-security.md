# ADR-031 — Sign-in limits, verification, withdrawn access and error logging

Status: implemented on `feat/m12g-auth-security` (Milestone 12g), pending review. Owner decisions of 27–28 Dec 2026. Amends ADR-011 (identity), ADR-025 (guest links), ADR-026 (operations) and ADR-027 (two-factor sign-in).

## Context

MBoard is on the public internet and will soon have invited users. An independent review looked at sign-in, account emails, access and error handling. This round makes sure that somebody else's attempts can't lock a person out, that an answer doesn't reveal whether an address has an account, that a person's access can be taken away completely, and that no log holds a token.

## Decisions

### Sign-in limits

| Counted for | Limit | Why |
| --- | --- | --- |
| Email and client address together | 5 in a minute | Stops quick guessing from one place |
| Email and client address together | 20 in 15 minutes | One client can't use up the limit of the address below |
| Email, from all addresses | 50 in 15 minutes | Stops guessing that is spread over many addresses |

- The window rolls: it is counted in twelve slices, so there is no clock minute at whose edge a client gets twice as many attempts. An attempt counts at most one slice too long.
- An attempt counts against all three limits or, when it is refused, against none. Trying again too early doesn't make the wait longer.
- Attempts are counted before the password is checked, right ones too.
- Behind Caddy the client address comes from the trusted proxy header (ADR-026). Without a trusted proxy all clients share one address, as before.
- **Accepted:** the limit per email applies to everybody, so after many attempts from several places the person may have to wait up to 15 minutes too. Without it, spread-out guessing would be unlimited. Sessions that are already open aren't affected.

### Account emails

Anyone who knows an address can ask for these emails, so they are limited in the database, on top of the limit of 3 requests a minute per client:

| Email | Per recipient | In total |
| --- | --- | --- |
| Password reset | 3 an hour | 30 a day |
| Verification, sent again | 3 an hour | 30 a day |

When a limit is reached the answer is the same `200` as always, and the log has one line without the address. Resend's free plan sends 100 emails a day. Resets and repeated verifications use at most 60 of them. The other 40 are for reminders (one a day per person), reminder previews (three a day per person) and the first verification email of a registration, which needs an invitation from an administrator. With ten people that is 10 reminders and room for the previews people really use.

### Answers that don't reveal an account

- An address without an account, or whose access was withdrawn, gets the same error as a wrong password, and the given password is hashed in every case, so the answer takes about as long.
- A request for a reset or verification email is answered before anything is sent. The email follows in the background, and a failure is logged as a code. The web is one long-lived process; an email that is waiting when the process stops is lost, and the person asks again.
- `EMAIL_NOT_VERIFIED` appears only after the right password.

### Verification and reset links

- A verification link works for 24 hours, a reset link for one hour. The pages and emails say so.
- After the right password for an unverified address, the sign-in page offers "Send the verification email again".
- If the email of a registration can't be sent, the account still exists and the page says that the email failed.
- A new password, by reset or in Settings, deletes all other open reset links of the account in the transaction that also forgets remembered devices.
- The sign-in, reset and registration forms submit with `POST`, and their button works only once the page is interactive. A password can't end up in the address bar.

### Sessions end after 90 days

A session still ends after 30 days without use, and use moves that end. New is an absolute end 90 days after the sign-in. Turning two-factor sign-in on replaces the session but keeps its start; a password change asks for the password and therefore counts as a new sign-in.

### Withdrawing access

An administrator withdraws a person's access in Settings › Administration › Users, or with `mboard-ops withdraw-access <email>` on the server. In one transaction:

1. `application_access_enabled` becomes false, so no sign-in and no private request works;
2. every session is deleted and every guest link revoked;
3. open BMW sign-ins are cancelled, and the BMW connection is signed out and its tokens deleted. The worker's stream ends when it next renews its lease, within about 30 seconds.

The person's vehicles, records, files and the row of their BMW connection stay. An audit record holds the counts. Giving access back only sets the flag again: guest links stay revoked and BMW needs a new sign-in.

- Nobody can withdraw their own access, and the last administrator's access can't be withdrawn. Two administrators who withdraw each other's access at the same moment can't both succeed.
- `resolve_guest_link` also checks the owner's access and verified address itself (`0025`), so a link stays closed even if it wasn't revoked.
- **An account is never replaced once it was admitted.** Accepting an invitation used to clear away an earlier registration of the same address that had no access. It now does so only for a registration that was never finished. A new invitation for an existing account is refused with a sentence that says what to do.

### Errors and logs

- **Database errors lose their values in one place.** Drizzle's error holds the statement with all parameters. `packages/db/src/query-errors.ts` replaces it at the single method that every statement passes, for the web, the worker and the operations commands. The new error keeps the SQLSTATE, the constraint and the table. Texts that MBoard's own migrations and functions raise are kept, because they are fixed.
- **Fixed codes only.** Better Auth's messages are mapped to codes, its error hook logs a code, and `onRequestError` logs an unhandled error with the route's pattern and Next.js's digest. In production an error that Next.js prints itself is reduced to its code and its code locations.
- **`400` means that the request is wrong:** its fields (`ZodError`) or its JSON. Everything else is logged and answered with a neutral `500`.
- **Free text has no control characters.** Notes may have tabs and line breaks.

### Smaller points

- At most 2 uploads at a time per person and 4 in total; above that `429 too_many_uploads`. An upload is held in memory while it is processed.
- `/update-user` is off: no page uses it.
- The internal registration secret is compared in constant time.
- A CSV cell is protected also when spaces come before the formula character.
- Better Auth skips its origin and redirect checks under `NODE_ENV=test`. `disableOriginCheck: false` keeps them on, so the tests exercise what production does.
- Expired rate-limit rows are deleted by the worker once a day through `delete_expired_rate_limits` (`0025`). The web still can't delete from that table.

### Dependencies

Dependabot opens one pull request a month each for npm packages, container images and GitHub Actions, without major versions, and security updates as they come. Dependabot updates an image only when it is written out in a `FROM` or `image:` line, so the Dockerfile no longer uses build arguments for its base images, and the smoke tests take their images from `compose.production.yaml`.

## Alternatives not chosen

- **A lockout after failed attempts:** anybody could lock a person out with their address alone.
- **A captcha:** a third-party request on the sign-in page, for an app of ten people.
- **Deleting an account instead of withdrawing access:** can't be undone, and the owner wants to keep the records.
- **An error-tracking service:** another place that receives personal data.
