# ADR-025 — Guest links: read-only sharing of one vehicle

Date: 2026-12-11
Status: Accepted with the Milestone 11b implementation (owner decisions of 11 Dec 2026); pending owner review

## Context

ROADMAP item 11b. The owner wants to give a potential buyer, and occasionally friends or family, an in-depth read-only look at a car's history and maintenance without an account. Until now MBoard had no access path without signing in. `docs/SECURITY.md` already set the boundaries: high-entropy secrets hashed at rest, scope per link, expiry and revocation, rate limiting, no indexing, no referrer leak, an exchange of the secret for a scoped session, authorized file access, and sensitive fields opt-in.

## Decisions (owner, 11 Dec 2026)

1. **Purpose:** a potential buyer's look at the car; "the more information the better", with per-link choices.
2. **One link = one vehicle**, named by the owner (e.g. "Buyer – Martin"). Anyone with the link can open it; the UI recommends one link per person so each can be revoked alone.
3. **Live data**, no snapshot.
4. **Expiry** 1 day, 7 days (default) or 30 days; no link without one; revocation is immediate.
5. **Choices per link:** the summary always (image, model, year, engine, colour, odometer with its date, current tires); VIN, factory specification, service history with notes, maintenance (upcoming services, open issues and tasks), modifications and wheels & tires on; costs off; invoices and documents off, with a warning that they may show the owner's name, address or personal ID code; albums chosen per link, none by default; photo places off (ADR-023).
6. **VIN on by default**, overriding the general VIN opt-in in `docs/SECURITY.md`: a car for sale shows its VIN publicly in its advert, and a buyer needs it to check the car.
7. **Never shared:** purchase price and acquisition details, fuel log, insurance and taxes/fees amounts, BMW connection/telemetry other than the odometer, account data, action-item and record history audit, archived and other vehicles.
8. **The BMW image is shown** on guest pages (closes ADR-022's open point).
9. **View count and last opened** are shown to the owner per link.
10. **A link's choices can't be edited:** create a new link and revoke the old one.

## Implementation decisions

### Secret, storage and the cookie exchange

- **Secret:** 32 bytes from `crypto.randomBytes`, base64url. Only the SHA-256 is stored, as 64 lowercase hex characters (CHECK and UNIQUE). Hex text rather than `bytea` keeps the column readable in reviews and matches the existing token handling; the entropy is in the secret, not the encoding.
- **Exchange:** `GET /share/<secret>` resolves, counts the view, sets the HttpOnly cookie `mboard_share` (`Path=/share`, `SameSite=Lax`, `Secure` under HTTPS, `Max-Age` = time to expiry) and redirects `303` to `/share`. The secret leaves the address bar, the history entry and any later `Referer`. `SameSite=Lax` (not `Strict`) so the cookie is sent when the guest follows a link to `/share` from a messaging app. The cookie holds the secret itself rather than a second token: a separate session table would add rows, expiry and cleanup for no extra protection, because the cookie is HttpOnly, path-scoped and the secret is re-checked on every request anyway.
- **Re-resolution on every request** of `/share` and every guest file. Revocation, expiry and archiving the vehicle take effect on the next request; there is no cached grant.
- **One neutral answer** for every failure (unknown, malformed, expired, revoked, archived vehicle, no cookie, a file that isn't included): the same small page, `404`. Malformed text is hashed and looked up too, so it takes as long as a wrong secret.

### Database

- `guest_links` (one boolean column per choice, NOT NULL without SQL defaults, so the API must set each) and `guest_link_albums` (composite FKs to the link and to `gallery_albums` including owner and vehicle, ON DELETE CASCADE for these rows only). Forced RLS with the owner policy; no worker grant.
- **Immutable choices in the database.** The web role may update only `revoked_at`, `view_count`, `last_viewed_at` and `updated_at`. A defect in the web process can't widen a link that has already been sent.
- **`resolve_guest_link(text)`**, `SECURITY DEFINER` with the `0019` hardening, is the only read outside an owner's context. RLS is forced for the tables' owner too, so like `storage_usage_by_owner` it sets each owner's context in turn; it visits every owner whether or not the link is found and restores the caller's context. It changes no row: counting a view is a separate update in the owner's context, so a plain lookup stays read-only. Rejected alternative: a policy that lets the web role read `guest_links` by hash without an owner context would weaken RLS for every query of that table.
- **`delete_archived_vehicle`** is replaced in full (the `0019` body plus the guest section, before the gallery), and the `pg_catalog` FK-coverage test has guest rows in its fixture.

### The guest view model

- `GuestViewRepository` reads in one read-only `REPEATABLE READ` transaction in the link owner's context. Sections that are off are not read. `buildGuestView` (`packages/domain/src/guest-view.ts`) copies the allowed fields one by one into a guest-only type; the page never receives a domain record.
- **No second copy of business logic.** The composers the owner's pages use (service history grouping, due evaluation, tire distance, modification cost lines, expense totals with "≈" and unknown counts) were extracted where they were page-local and are called by both.
- **Costs:** fuel, insurance and taxes & fees are removed before any total, also from a service event's or a modification's total, so a fuel expense linked to a service event can't reach the page. The purchase price is not an expense and is never selected.
- **Documents:** only attachments linked to a record the page shows (service event, modification, tire set, factory build sheet); a file attached only to an expense or an action item never is.

### HTTP

- **CSP:** `proxy.ts` (Next.js 16 middleware, matcher `/share` only) sets a per-request nonce policy with no third-party origin. The rest of the app's headers are unchanged. Next.js applies the nonce to its own scripts. The neutral page and the redirect send a static policy that allows nothing but inline styles.
- **Headers** on every `/share` response and file: `no-referrer`, `noindex, nofollow`, `private, no-store`, `nosniff` (in `next.config.ts` and on the route handlers' own responses).
- **Rate limit:** 20 failed lookups per minute per client IP in process memory, keyed like the sign-in limiter (Better Auth `getIP`). While blocked, every lookup is refused. Until M12 configures a trusted proxy there is no client IP in production and all clients share one bucket: a guesser can block all guests for a minute, which fails safe. A distributed limiter waits for a second process.
- **Logging:** `next dev` doesn't log `/share/` request URLs. A reverse proxy's access log must not record the path of `/share/<secret>` (M12).

### Owner UI

- Settings → Sharing, between Data & storage and Administration. The link is shown once after creation with a copy button and a selectable field. Revoke (active or paused links) and Remove (expired or revoked).
- **Paused:** a link of an archived vehicle doesn't open ("Not working · the vehicle is archived"). "Restore vehicle" in My Garage (since M12h, ADR-032; before that an archived vehicle could not come back) opens it again if it hasn't expired or been revoked; it can be revoked at any time.

### Also in this milestone

- **E2E seed email-verification budget:** under `APP_ENV=test` only, `MBOARD_TEST_VERIFY_EMAIL_RATE_LIMIT_MAX` raises Better Auth's `/verify-email` limit (the E2E seed sets 1000). Production limits are unchanged: the variable is ignored unless `APP_ENV=test`, and a malformed value fails the environment check.
- **The invitation form** no longer stays on "Issuing…" when the request fails: the client helpers never throw, show the error and re-enable the button.

## Consequences

- A buyer gets a live, revocable, read-only page without an account; the owner controls each link's contents and sees whether it was opened.
- Whoever has the link can open it, and can forward it. One link per person, short expiries and revocation are the controls; per-guest identity is deferred.
- Free text (notes, document names) is shown as recorded; MBoard doesn't redact it.
- Usable from other devices only once MBoard is hosted (M12). Locally the owner tests links in a private window.
- Deferred, with reasons, in `docs/DECISIONS_AND_OPEN_QUESTIONS.md`: editing a link, several vehicles per link, a PDF buyer report, guest comments, per-guest identity, fuel/insurance/taxes, download-all, live BMW data beyond the odometer, analytics beyond the view counter.
