# ADR-022 — Factory Specification from the owner's CarData archive, and the BMW vehicle image

Date: 2026-12-07
Status: Accepted with the Milestone 10a implementation (owner decisions of 6–7 Dec 2026); pending owner review

## Context

ROADMAP item 10 combined Factory Specification and Gallery. UI_SPECIFICATION §09 asked for searchable factory data and option codes with their exact source, a private build sheet, factory data kept separate from modifications, and an official image only if its use is permitted. DECISIONS kept "Complete factory codes and BMW vehicle image rights" open. The owner can download a BMW CarData archive (XML) from the MyBMW portal; it holds the basic vehicle data (identity, paint, construction date, the option-code list) and a BMW render of the car, alongside telemetry that is excluded data in MBoard (position, fault memory, service messages, contracts, the service partner). On 6–7 December 2026 the owner settled the scope before implementation.

## Decisions

1. **Item 10 is split.** M10a is the Factory Specification and the BMW vehicle image. M10b is the Gallery, later; it will add "use my own photo" as the vehicle image. Nothing is built for the gallery in M10a. The split ships the factory page without waiting for the gallery's storage and quota design.
2. **No factory-versus-current comparison.** The page shows the complete factory specification only; modifications stay on their own page. This closes the item ADR-021 deferred to M10. A comparison would need a mapping from parts to option codes that does not exist and would mostly duplicate the Modifications page.
3. **Data entry: archive upload, then hand edits.** The owner uploads the CarData archive in the app (preview, then apply) and can enter or edit facts and option codes by hand. The archive is the owner's own data, and the preview shows exactly what changes before anything is stored.
4. **New dependency `fast-xml-parser@5.12.1`.** It is the newest stable version that clears the repository's package-age policy (pnpm's default one-day minimum release age, the rule applied to `sharp` in M5b; 5.12.1 was published on 13 Nov 2026), pinned exactly. It is pure JavaScript with no native build, has a built-in validator, and can switch off all entity processing. It brings seven small dependencies, all older than the policy minimum.
5. **No live BMW request.** A live basicData and image fetch for connected vehicles comes later, before any friends beta. M10a adds no provider call.
6. **Option names in BMW's wording, tidied.** A 58-entry catalogue (from the BMW AIR report "Optional equipment ex works") ships in `packages/domain`. Obvious typos and abbreviations are fixed, and BMW's verbatim wording stays searchable. A code outside the catalogue shows "Name not known" until the owner names it, and a name the owner sets always wins.
7. **Overview shows the image mirrored, the Factory page unmirrored.** On Overview the car's nose points left (as in the approved Overview mockup), using a CSS transform only. The stored file is unchanged. BMW's placeholder plate reading backwards when mirrored is accepted.
8. **No colour swatch.** BMW gives no colour value, so the paint is text only ("Long Beach Blue metallic"). MBoard never invents a hex colour.

## Implementation

- **Archive reading (`packages/integrations/src/cardata-archive.ts`, behind the domain port `CarDataArchiveParserPort`).**
  - Only the root `vin` attribute, the `basicVehicleData` name/value pairs and the `vehicleImage` leave the parser. Every other section is parsed only as far as well-formedness requires and then discarded. It is never stored, logged or returned, and the uploaded file is not kept.
  - Refused as 400 `invalid_archive`:
    - invalid UTF-8 (fatal decoder);
    - any `<!DOCTYPE` or `<!ENTITY` in the raw text, checked before parsing;
    - malformed XML;
    - a root other than `customerArchiveContent`, or a root without a `vin` attribute;
    - not exactly one `basicVehicleData` (1–500 values);
    - more than one image, invalid base64, or bytes the M5b pipeline does not accept as an image.
  - Entity processing in the library is off. Only the five XML built-ins are decoded, by MBoard, in the returned values. The 5 MB limit is enforced while the body streams (the M5b bounded reader) and again in the parser.
- **Mapping (pure, `packages/domain/src/factory.ts`).**
  - Twenty-six standard fact keys in five groups: Vehicle, Engine and drivetrain, Colour and trim, Production, Identification. Up to ten own fields go in Other.
  - Only the documented values are mapped: steering LL/RL, head unit NBTEVO, True/False → Yes/No, propulsion BE → Petrol, drive train CONV → Combustion, the paint capitalised with "metallic" in lower case, and the date part of the construction date. Any other value is stored as BMW wrote it.
  - Every imported fact keeps BMW's text in `raw_value`. The country code and the SIM status are ignored.
  - Option tokens are split on commas and whitespace, upper-cased and de-duplicated.
- **Import plan (pure, preview = apply).** The archive plus the stored facts, options and image give one plan, and the same function runs again inside the apply transaction under a per-vehicle advisory lock.
  - Facts are set when missing and updated when their source is the archive. Facts entered by hand (AIR report or own entry) are never overwritten; they are listed as "kept (your entry)".
  - Archive codes that are missing are added. Archive options no longer in the archive are removed. Hand-entered options are never touched.
  - The image is replaced only when the processed checksum differs. An archive without an image keeps the current one.
  - Applying the same archive again changes nothing.
- **Image.**
  - The archive's PNG goes through the M5b pipeline (magic bytes, 80 MP limit, metadata stripped, WebP ≤ 2560 px) and keeps its transparency (a regression test covers it). It counts towards the owner's 250 MB quota.
  - It is written to storage before the transaction, as an M5b upload is, and deleted again if the transaction does not link it.
  - A replaced or removed image is deleted after the commit when it has no other link. Removing it needs `confirmFileDeletion=true` when that would delete the file.
- **Data (migration `0016_m10a_factory_specification`, additive).**
  - Enums: `factory_source`, `factory_fact_key` and `factory_attachment_role`.
  - Tables: `factory_facts`, `factory_options` and `factory_attachments` (roles `vehicle_image` and `document`, at most one `vehicle_image` per vehicle). The constraints are listed in DATABASE_SCHEMA.
  - All three tables have forced RLS, web grants only and the worker revoked. Existing rows and the `vehicles` table are unchanged.
  - Attachments gain the public target kind `factory_specification` (the target id is the vehicle id). The vehicle image uses an internal link kind (`vehicle_image`) that the attachments routes refuse, so the M5b last-link rules count it but it can only be removed through the factory routes.
- **API:**
  - `GET /api/v1/vehicles/{vehicleId}/factory-specification`
  - `POST …/import?mode=preview|apply`
  - `PATCH …/facts`
  - `POST …/options`, and `PATCH` and `DELETE …/options/{code}`
  - `DELETE …/image`

  Every route checks sign-in first. The option code is not a UUID, so only the vehicle id goes through the UUID guard and the service validates the code (an invalid one is not found).
- **UI:**
  - `/factory-specification`: a header with "Import CarData archive" and "Edit"; a hero with the summary and the unmirrored image; fact group cards; an option codes card with search, a collapsed technical/market group and per-row Rename/Remove; and build sheet and documents through the M5b attachments section.
  - The Overview hero gains the mirrored image and a "Factory specification" link. (The paint line it first had was removed in the follow-up of 7 Dec 2026; the image is trimmed of transparent margins at import and sized by its own aspect ratio.)

## Rights and exposure

The image comes from the owner's own CarData archive and is shown only to its owner (owner-scoped storage and routes, like every attachment). Whether guest links may show it is decided with sharing in M11.

## Deferred (recorded, not scheduled)

- **Live basicData and image fetch for connected vehicles.** Before a friends beta; it needs a separate live-request authorization.
- **The gallery and "use my own photo" as the vehicle image.** M10b.
- **A vehicle image in My Garage.** Not needed for the first version; My Garage is unchanged.
- **The vehicle image on guest links.** M11 sharing.
- **A factory-versus-current comparison.** Dropped by the owner.

## Amendment — M12i (31 Dec 2026, ADR-033)

- **The owner's own picture.** Besides the archive's image the owner can upload a PNG or WebP with a transparent background; `image_source` says which one it is. Decision 7 (mirrored on the Overview, unmirrored on the Factory page) holds for BMW's image only; an own picture is never mirrored. The import plan has a new outcome for it, `kept_own`.
- **The catalogue** has 82 entries: 24 names for older cars were added after the existing ones of their group.
- **Codes with three characters** get a leading zero (`210` → `0210`), and several codes can be added from a pasted list.
- **The import button** is a quiet text link for a car that never had a BMW link.
