# ADR-032 — Correcting odometer readings, edits from two places, restoring a vehicle

Status: implemented on `feat/m12h-data-accuracy` (Milestone 12h), pending review. Owner decisions of 30 Dec 2026. Amends ADR-011 (odometer), ADR-020 (expense statistics) and ADR-025 (guest links of an archived vehicle).

## Context

A person with a car without BMW CarData depends on what is typed. One wrong odometer reading could not be corrected: every later, right reading was set aside because it was lower, and schedules, tire distance and cost per km kept using the wrong one. The same could happen with one wrong value from BMW. Edits from two tabs overwrote each other without a word, and an archived vehicle could not come back.

## Decisions

### Marking a reading as wrong

- My Garage › Odometer history offers "Mark as wrong" for every reading, entered or from BMW, in the row's three-dot menu (a "Wrong reading" button in `v0.19.0`, which read as if every reading were wrong; changed in M12i). It gets the review status `rejected` with who and when, stays in the list, and is used nowhere: every query of the current odometer already takes accepted readings only.
- In the same transaction, under the vehicle's odometer lock, the readings that were set aside are checked again, oldest first, each accepted one counting for the next. A set-aside value beyond the daily limit below stays set aside, so a second typing error isn't accepted by the correction of the first.
- "Restore", in the same menu of a marked reading, works the same way. A restored reading is accepted when it fits the accepted readings in time order and is set aside otherwise. The daily limit isn't applied, because the owner has just decided about this value.
- Both write an audit record. Not possible for an archived vehicle.

**A column grant, not a function.** Migration `0026` grants the web role UPDATE on `review_status`, `rejected_at` and `rejected_by_user_id` only; the forced owner policy applies. A `SECURITY DEFINER` function would have needed the time-order rule a second time, in SQL, next to the one in TypeScript that manual entry and the worker use. With the grant there is one rule, and the web process still can't change a reading's kilometres, time, source or owner, and can't delete it. The worker gets no UPDATE.

### Asking before a jump

A new value is asked about when it would become the current reading and is

- more than **5,000 km** above the last accepted reading, or
- more than **1,000 km for each day** since that reading (at least one day counts).

The server answers `409 odometer_jump_confirmation_required` and has saved nothing; the form asks "That's 758,000 km more than the last reading. Save anyway?". The rule is on the server, so no form can miss it.

| Entry | Rule |
| --- | --- |
| Quick actions and My Garage | Asked |
| Service events, new and edited | Asked, by calendar day; an edit only when its km changed |
| Tire switch, change of wheels, first mount of a set | Asked, by calendar day, with the existing confirmation |
| Refuels | Asked when an odometer is entered with a new refuel (since M12i, ADR-033); it is saved as an ordinary reading |
| Past tire periods, corrections of a period, the history import | Not asked: they describe the past or are checked in a dry run |

### Values from BMW

Nobody can be asked, so a BMW value more than 1,000 km for each day above the last accepted reading is set aside for review. The 5,000 km limit doesn't apply: after a long pause a real value can be far above the last one. With 84,100 → 841,500 → 84,200 → 84,350 the second value is set aside and the others are accepted. If a set-aside value was right after all, the owner can mark it as wrong and restore it, which accepts it if no later reading is lower.

### Edits from two places

Every edit of a vehicle, refuel, service event, action item, expense, schedule, modification, tire set, wheel set and tire period names the `updatedAt` it was made from. The repository compares it under the row's lock and otherwise answers `409 record_changed`: "This record was changed elsewhere. Reload it.", with a Reload button. Nothing is merged. Creating and deleting are unchanged.

`updateRefuel` locks the station before the refuel, the order in which renaming a station does, so the two can't wait for each other.

### Restoring a vehicle

"Restore vehicle" brings an archived vehicle back with everything recorded for it, with an audit record. Its BMW link stays disabled and needs a new sign-in. It becomes the selected vehicle only when no other one is selected. Guest links that were paused open again if they haven't expired or been revoked.

### Honest statistics

- The comparison with last year needs a known amount on both sides. No records, or only unknown amounts, isn't €0.
- The comparison, Cost per km and Cost of ownership say how many amounts are unknown and not included.

## Consequences

- A correction changes schedules, tire distance, costs per km, reminders and the guest page at once, because all of them read the accepted readings.
- Other clients of the internal API must send `updatedAt` with an edit; without it the answer is `400`.
- The jump limits are fixed numbers in `packages/domain/src/odometer.ts`. A real drive of more than 1,000 km in one day needs one more click, or for BMW values is accepted when the next value fits the limit.
- Going back to `v0.18.0` needs `scripts/rollback.sh`, as for every release with a migration: older code doesn't know the status `rejected`.
