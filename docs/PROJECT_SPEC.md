# Product specification

## Goal and rollout
MBoard (YOUR M. IN FOCUS.) is an English-first responsive personal car ownership, maintenance, history and telemetry dashboard. Initial owner: 2020 F87 M2 Competition. Invite-only design for up to 10 users, likely 5–7 active; future product optional. Account can own multiple vehicles; one selected vehicle context per screen, selector hidden for single car. Manual cars and manual odometer supported. Own BMW personal integration proven; other users' BMW data disabled pending terms review/authorization. No subscriptions/billing in MVP. No public registration, public profiles or leaderboard. PWA installability before native mobile; future React Native/Expo optional.

## Navigation
Overview; Maintenance; History; Wheels & Tires; Fuel (M7; formerly "Fuel & Consumption"); Expenses (M8; formerly "Statistics & Expenses"); Modifications; Track Days; Factory Specification; Gallery; Settings. No Diagnostics page. Mobile persistent Overview, Maintenance, +, History, More. + opens quick actions (service, refuel, tire switch, expense, action item, photo). Desktop sidebar and page-specific actions. No GPS/routes, direct OBD/BimmerLink, ECU writes, alignment reports, tread/pressure/temperature history or separate current configuration page. (Wheels are a separate record since M6 by owner decision, ADR-018; distance follows the tires.)

## MVP acceptance
- Private sign-in with durable sessions, invite-only, tenant-scoped vehicles; no BMW required. Owner can add manual odometer, log multi-item work, attach invoice, see history and next custom service, switch tires, add refuel/expense/modification/action item. Server recomputes summaries from canonical records.
- BMW personal provider initial REST, streaming worker, normalize/dedup/refresh and reconnect; show per-field actual timestamp and sync status. Manual overrides with provenance. No live telemetry claims.
- Custom maintenance intervals independently editable; CBS informative, not reset by app. Email near due and due, optional overdue, per cycle dedup; no low fuel/fault emails.
- All remaining screens, exports, gallery, sharing and PWA delivered in later milestones before full v1. Friends/manual beta only after security and privacy checks. BMW connected beta after authorization review. Mobile app, paid product, advanced analytics and more providers later.

## Data quality
Use actual values only; estimate labels and unknown states visible. Distinguish vehicle lifetime, owner's actual ownership, recorded coverage and cost period. Imported history prior to acquisition is separate from owner spending. No sample facts outside demo. Keep original provenance and precision. Owner edits audited. Record once and surface across all views. Personal imports local only; demo fictional, separate tenant.

## Information hierarchy
Provide high information availability with low visual clutter. Primary information is immediately visible; secondary information belongs in lower-priority sections, expandable areas, or detail views, and not every stored field needs its own visual element. Prefer actual measured information over speculative estimates. User-defined maintenance schedules take priority over BMW recommendations, which remain supplemental. Final hierarchy and placement are refined through hands-on owner testing without crossing milestone boundaries or redesigning unrelated pages.

## Final handoff decisions
Use self-hosted modular monolith + long-running worker on one EU VPS initially; target 4–8GB RAM, preferably 8GB if economical; no procurement now. GitHub repository (now public), local VS Code/Codex review workflow. Invite-only max ~10 initial users, no billing. Owner-assisted BMW setup only after approval for other users, with each person authorizing their own account. Friends can use manual mode independent of BMW. Future product and native app are expansion paths, not requirements now. Scope and visual references are approved; actual implementation choices and version pins still require bootstrap verification.
