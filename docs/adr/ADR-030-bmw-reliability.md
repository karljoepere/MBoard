# ADR-030 — BMW failure handling, one car per connection and the data alarm

Status: implemented on `feat/m12f-bmw-reliability` (Milestone 12f), pending review. Owner decisions of 27 Dec 2026. Amends ADR-013 (BMW integration), ADR-014 (the Overview's "Live" state) and ADR-028 (one more reminder).

## Context

The BMW connection has been live since 21 Dec 2026. An independent review compared how the code handles failures with how BMW and MQTT.js really report them. The result: short interruptions must not cost the owner a new sign-in, a real refusal must not be retried for ever, and somebody has to notice when data stops, even when MBoard's own email doesn't work.

## Decisions

### A new sign-in only when BMW refuses

- `reauthorization_required` follows only from `invalid_grant`, a `400` or `401` of the token endpoint, or an answer for another BMW account.
- After any other failed refresh (DNS, connection, timeout, `429`, `5xx`, an unreadable answer) the stored tokens stay and the next try waits 1, 2, 5, 10 and then 15 minutes. `Retry-After` makes a pause longer, never shorter, and counts for at most one day.
- The pause is shared by the stream and the syncs of a connection and is kept in memory: a restarted worker tries once at once. New tokens end it.
- Tokens are renewed 10 minutes before they end. Meanwhile, and while renewing fails, the stream keeps running until its token ends. Syncs wait.
- **Accepted:** BMW replaces the refresh token with each use. If BMW used it up in a request whose answer was lost, the next try is refused with `invalid_grant` and the owner signs in again. Nothing on MBoard's side can tell the two cases apart earlier.
- `token_refresh_failing_since` records since when renewing fails, for the data alarm.

### Three ways a stream ends

| End | Example | What follows |
| --- | --- | --- |
| Planned | New tokens | Reconnect after 65 to 80 seconds; not counted as a failure |
| Failure | Network, broker, lost lease, wrong car or topic | Reconnect with a growing pause; the count starts over after a message or a connection of 10 minutes |
| Refusal | Login refused (`0x86`, `0x87`) or subscription refused | Once more with freshly renewed tokens; refused again: `reauthorization_required` with `stream_login_refused` or `stream_subscription_refused` |

MQTT.js 5 reports a refused login in `error.code` and a refused subscription only in `error.packet.granted`; `reasonCode` stays as a fallback. The tests get these errors from the real library.

### 65 seconds between connections, also across restarts

`last_stream_disconnected_at` is written before the lease is released, and `acquireLease` waits for the rest of the 65 seconds. If it isn't known (rows from before `0024`), the worker's own start counts. A lease lasts 95 seconds, so a worker that died can't be followed too early either.

The time counts from the moment the client's socket is really closed. MQTT.js's `end()` doesn't guarantee that: it calls back at once while a login is unanswered, and a second, forced `end()` does nothing while the first waits for a broker that never closes its side. `BmwMqttStream.stop()` therefore destroys a socket that is still open after the 5-second graceful close and waits for its `close`, at most 1 more second.

### A snapshot after an interruption

After an interruption (an unplanned end, or a gap of more than 3 minutes) the worker requests a REST snapshot, because the stream doesn't repeat what it missed. The earlier rule skipped it when any sync had run within six hours, also one from before the gap. Now only two things hold it back: a requested snapshot that hasn't started yet covers the gap already, and between two such snapshots there is at least one hour. That is at most 24 a day, about half of BMW's 50 requests, so "Sync now" and the regular sync still fit.

### Messages the stream doesn't know

A message without a supported key is skipped. A malformed entry is set aside and the rest of the message is used. Both are counted, and the sums are logged at most hourly without a key or a value. Only a message for another VIN or topic ends the session.

### One car per BMW connection

Linking a second car to a connection is refused with a sentence that names the first car (`409 bmw_connection_in_use`). The data model still allows several links; nothing was changed for the existing one. The Overview's "Live" state comes from the car's own link. Invited friends will each have their own BMW account and connection (M13).

### Signing in again doesn't touch the working connection

- "Start personal authorization" asks BMW for the device code first. The old connection keeps its state and tokens until BMW has confirmed the new sign-in and its tokens are stored. An abandoned sign-in leaves everything as it was.
- After the approval the tokens are stored first. Loading the list of cars is a step of its own that can be repeated from Settings ("Load vehicles from BMW") without a new sign-in.
- A `5xx`, a timeout or a lost connection while waiting for the approval counts as "still pending".
- A connection that stays in `authorization_pending` or `mapping_required` for an hour gets the reminder line "BMW sign-in not finished", once and again after 3 days, like a needed new sign-in.

### A data alarm that doesn't depend on MBoard's email

Once an hour, and right after its start, the worker checks for: no BMW data for 24 hours, a sign-in needed or unfinished for 24 hours, a failing token refresh for 24 hours, unreadable credentials, and a last reminder run that finally failed. It pings a Healthchecks check of its own (`HEALTHCHECKS_DATA_URL`): the URL when all is well, `/fail` otherwise. Healthchecks sends the email.

- Without the setting nothing is pinged; the check still runs and Administration › Health shows its result.
- A check that couldn't run pings nothing, and is tried again after 5 minutes. Its silence becomes an alarm after the check's grace time.
- `disconnected` never alarms. A connection that has just become ready gets a day for its first data.
- **Why the worker and not the web:** only the worker can decide whether the stored credentials can be decrypted, and it runs without a visitor.
- **Why a database function:** the worker role can't read other states than `ready` or any reminder table. `data_alarm_facts` gives it states and times only.
- **Accepted:** a car that isn't driven and a BMW account without a successful sync for 24 hours look the same. A successful sync counts as a sign of life, so a parked car alone doesn't alarm.

### Every state as a sentence

Settings › BMW CarData names the car of each connection and says what happens next. Interruptions that need no action say so ("BMW didn't answer; retrying automatically"). Codes stay in the server log and in API answers.

## Consequences

- Migration `0024` adds three nullable times, two reminder kinds, one status row and two functions. No existing row changes.
- Going back to `v0.16.0` works with the new schema, with one exception: if a "BMW sign-in not finished" reminder has been recorded, the older reminder job can't read it and fails for that user. Use the rollback with the deploy's backup then.
- No test may contact BMW. A guard in the test setup refuses every host that isn't local (`docs/TESTING.md`).
- Real BMW behaviour in these failure cases is not verified; the rules rest on BMW's documentation, the MQTT standard and the library.
