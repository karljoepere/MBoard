# ADR-027 — Two-factor sign-in

Date: 2026-12-21
Status: Accepted with the Milestone 12b implementation (owner decisions of 21 Dec 2026); pending owner review

## Context

MBoard has been live for the owner since 21 Dec 2026 (M12a, ADR-026). Until now a password was the only thing standing between the internet and the owner's data and live BMW connection. The owner uses MBoard as an iPhone home-screen app and on a Windows PC.

## Decisions (owner, 21 Dec 2026)

1. **Split:** M12b is two-factor sign-in alone. Email reminders, performance work and the pilot's findings move to M12c.
2. **Factor:** an authenticator app (time-based codes: 6 digits, 30 seconds) plus 10 one-time backup codes. No SMS or email codes, no passkeys.
3. **Remembered device:** "Remember this device for 30 days" on the code step, off by default.
4. **Optional per user**, off until the user turns it on in Settings › Account. Nobody is forced.

## Library: Better Auth's `twoFactor` plugin

MBoard uses the `twoFactor` plugin of the pinned `better-auth` 1.7.27 (no version change, no patch). Its source (`dist/plugins/two-factor/*`, `verify-two-factor.mjs`, the router and rate limiter) was read before it was configured. It behaves as follows:

- **Enable** (`POST /two-factor/enable`, session and password) stores a new secret, encrypted, with `verified = false` and returns the `otpauth://` URI and 10 backup codes. A second call before confirming replaces the unconfirmed secret; with a confirmed secret it answers `TOTP_ALREADY_ENABLED`.
- **Active only after a first code:** `verify-totp` with a session sets `users.two_factor_enabled`, creates a new session, deletes the old one and then sets `two_factors.verified = true`. Until then sign-in is unchanged.
- **Sign-in with two-factor on:** after the password, an after-hook deletes the new session, sets a signed `two_factor` cookie (10 minutes) that names a `verifications` row (`2fa-<random>`, value = user id) and answers `{ twoFactorRedirect: true }`. Only `verify-totp` or `verify-backup-code` with that cookie creates the session; the challenge row is consumed atomically, so it works once.
- **Limits:** 5 attempts per challenge (then `TOO_MANY_ATTEMPTS_REQUEST_NEW_CODE` and the challenge is gone); 10 consecutive failures across challenges and factors lock the second factor for 15 minutes (`ACCOUNT_TEMPORARILY_LOCKED`, also for backup codes); the plugin's own rate limit is 3 requests per 10 s per IP on `/two-factor/*`. TOTP accepts the code of the current step and one step either side.
- **Backup codes** are `XXXXX-XXXXX` (letters and digits, case-sensitive); a used code is removed with a compare-and-swap on the stored value, so two simultaneous uses of one code succeed once.
- **Remembered device:** a `verifications` row `trust-device-<random>` (value = user id, 30 days) and a signed cookie bound to the user id and the identifier by HMAC. Each sign-in with it deletes the row and makes a new one for another 30 days.

### Three gaps, and how MBoard closes them

1. **Turning on replaces only the current session**; other signed-in devices stay signed in. MBoard's `databaseHooks.user.update.before` runs when the plugin writes `two_factor_enabled = true`: in one transaction it signs every other session of the user out and forgets every remembered device, **before** the flag is written. If that fails, the hook throws, the flag is not written, two-factor stays off and the dialog says it didn't work. (If the clean-up succeeded and the flag write itself then failed, the other devices are signed out while two-factor is still off — harmless, they sign in again.)
2. **Remembered devices survive** a password change, a password reset and turning off (which removes only the current device's row). MBoard forgets **all** of the user's remembered devices on each of them: for a password change or reset in `databaseHooks.account.update.before`, inside Better Auth's own transaction for the password write (through `getCurrentAdapter`), so if they can't be forgotten the password isn't changed either; for turning off and on in the user hook above, before the flag is written. A password reset names its account only through the token, so a `before` hook on `/reset-password` resolves the token to the user id first.
3. **`/two-factor/get-totp-uri` returns the secret again** to anyone holding a session and the password. MBoard never shows the secret again, so the path is disabled (`disabledPaths`, 404), as are `/two-factor/send-otp` and `/two-factor/verify-otp` (MBoard sends no codes).

### Two more points

- **The confirmation is not one transaction.** `verify-totp` sets `users.two_factor_enabled` through the user update and `two_factors.verified` afterwards through the raw adapter, outside any transaction (Better Auth gives an endpoint no transaction, and the raw adapter does not join one). If the second write failed, the account would have the flag on and an unconfirmed secret: app codes are refused (`TOTP_NOT_ENABLED`) although backup codes still work. The way out is the recovery command below. Not patched in the library.
- **Renewal of remembered devices on each sign-in** (another 30 days each time) is the library's behaviour and accepted: a device used at least once a month stays remembered until the password changes or two-factor is turned off or on.

## MBoard's rules

- **Configuration** (`apps/web/lib/auth.ts`): TOTP 6 digits/30 s; backup codes 10 × 10 characters, stored encrypted; account lockout on (10 failures, 15 minutes); `trustDeviceMaxAge` 30 days; challenge cookie 10 minutes; no OTP sender; `allowPasswordless: false`; `skipVerificationOnEnable: false`. A `before` hook forces `method: "totp"` and the issuer on every enable call: **"MBoard"** in production, **"MBoard (local)"** everywhere else, so a development entry can't be mistaken for the real one.
- **Turning off and new backup codes need the password** and a valid session. (Corrected 21 Dec 2026: turning off does not need a *fresh* session. In better-auth 1.7.27 `/two-factor/disable` uses `sensitiveSessionMiddleware`, which reads the session from the database but doesn't check its age.) New codes replace all earlier ones.
- **No usable session at the code step.** The password step leaves only the challenge cookie; pages and `/api/v1` see no session. When the code is checked, a `before` hook re-reads the challenge and refuses (`SIGN_IN_NOT_ALLOWED`) if the account's access was withdrawn meanwhile (`application_access_enabled`), deleting the challenge.
- **No other way around the code.** The other routes that touch sessions were checked: email verification has `autoSignInAfterVerification: false`, a password reset creates no session (and revokes all), registration through an invitation creates no session, change password needs a session already, public sign-up is refused. Tests cover the reset and the configuration.
- **Rate limits per client IP** (behind Caddy from `TRUSTED_PROXY_CIDRS`, ADR-026): 10 per minute for `verify-totp` and `verify-backup-code` (two typos and a retyped code stay far below it); 5 per minute for enable, disable and new backup codes. These rules replace the plugin's 3 per 10 s for those paths. The per-email sign-in limit (5 per minute) is unchanged. `MBOARD_TEST_TWO_FACTOR_RATE_LIMIT_MAX` raises them under `APP_ENV=test` only.
- **Audit rows** (`audit_records`, through `AccountAuditRepository`): `account.two_factor_enabled`, `account.two_factor_disabled`, `account.two_factor_backup_codes_created`, `account.two_factor_backup_code_used` (a sign-in with a backup code) and `account.two_factor_reset` (recovery command). Never a code, secret or URI.
- **Secrets stay put.** The secret, the `otpauth://` URI and the codes appear only in the answers to enable and new-codes and in the open dialog's memory; never in logs, audit rows, URLs (other than the deliberate `otpauth:` link), error reports, the data export, `localStorage` or `sessionStorage`. `/api/auth/*` answers carry `Cache-Control: private, no-store`. Settings shows only the number of unused backup codes, counted on the server.
- **Encryption and `BETTER_AUTH_SECRET`.** Better Auth encrypts the secret and the backup codes with XChaCha20-Poly1305 under SHA-256 of `BETTER_AUTH_SECRET`. **Changing `BETTER_AUTH_SECRET` makes every stored secret and backup code unreadable:** everyone with two-factor on must be reset with the recovery command. Better Auth's versioned-secret rotation is not configured.

## Database (migration 0022, additive)

- `users.two_factor_enabled boolean not null default false` — every existing account is off and signs in as before.
- `two_factors`: `id`, `user_id` (unique, FK to `users` with cascade), `secret`, `backup_codes` (both encrypted text), `verified boolean not null default false`, `failed_verification_count integer not null default 0` (CHECK ≥ 0), `locked_until`, `created_at`. No `updated_at`: the plugin's updates would never set it.
- **No RLS**, like the other Better Auth tables: access by grants. The web roles get SELECT/INSERT/UPDATE/DELETE; the worker roles and PUBLIC nothing (explicit REVOKE). The data export never reads it.
- `purge-after-transfer` (the initial transfer's clean-up) also deletes every `two_factors` row and turns every flag off.

## Sign-in and Settings

- **Code step on the same page** (`components/login-form.tsx`): the password form is replaced without a page load by "Enter your code" with one field (`inputmode="numeric"`, `autocomplete="one-time-code"`, focused, pasted codes with spaces accepted, no auto-submit), "Remember this device for 30 days" (unticked), "Use a backup code" (and back) and "Back to sign-in". The password is never kept. Refusals: wrong code (stay), too many attempts, locked for 15 minutes, expired step and withdrawn access (back to the password form with the reason).
- **Settings › Account, "Two-factor sign-in"** between Profile and Active sessions: off — "Ask for a code from your phone when you sign in." and "Turn on"; on — "On", the number of unused backup codes (a warning at 3 or fewer), "New backup codes", "Turn off". Turning on: password → QR code, setup key (in groups of four, copyable) and an "Open in authenticator app" `otpauth:` link (on a phone the link and key come first, on a computer the QR code) with the first code → the backup codes with Copy, Download (a `.txt` made in the browser) and "I saved my backup codes" before "Done"; it says the other devices were signed out. Closing before the code leaves two-factor off; closing at the backup codes leaves it on, and the card offers "New backup codes".

## QR code: `lean-qr` 2.7.4

- The QR code is generated in the browser and drawn as one inline SVG path (dark on white, 4-module quiet zone, error correction at least M). Nothing is fetched from a service and the CSP is unchanged.
- **`lean-qr@2.7.4`**, pinned exactly in `apps/web`: MIT licence, no dependencies, latest release published 7 Sep 2026, 6.9 KB main module (about 69 KB unpacked with its CLI and extras, which MBoard does not import). Chosen over `qrcode` (several runtime dependencies, PNG/canvas code MBoard doesn't need) and over writing an encoder (more code to review). A unit test decodes its output with an independent decoder (format bits, mask, placement, Reed–Solomon) and compares it with the worked example of ISO/IEC 18004.

## Recovery: `mboard-ops reset-two-factor <email>`

For a lost phone without backup codes (with a backup code, the owner signs in and turns two-factor off and on). Runs in the tools image as the migration owner, without signing in, while web and worker keep running. In one transaction, for exactly one account with that address (case-insensitive): delete its `two_factors` row, turn the flag off, delete all its sessions, remembered devices and pending code steps (with their attempt counters), and write an audit row. An unknown address (exit 3) or an account without two-factor (exit 4) changes nothing and says so. It prints counts only — never the address, a name or a secret. The password and the data are unchanged. Runbook: `docs/DEPLOYMENT.md`, "Lost phone".

## Left out

Passkeys/WebAuthn, SMS or email codes, forcing two-factor for everyone or for administrators, an administrator's reset button (M13), showing the secret again after setup, and replay protection for a TOTP code inside its validity window (Better Auth doesn't record used time steps; a code is valid for at most about 90 seconds).

## Consequences

- An attacker with the password alone can't sign in; with the password and one backup code, once.
- The owner can lock themself out only by losing both the phone and the backup codes; the recovery command on the server is the way back.
- Replacing `BETTER_AUTH_SECRET` now also means resetting two-factor for every account that uses it.
