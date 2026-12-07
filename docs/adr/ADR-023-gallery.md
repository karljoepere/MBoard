# ADR-023 — Gallery: photos and albums

Date: 2026-12-07
Status: Accepted with the Milestone 10b implementation (owner decisions of 7 Dec 2026); pending owner review

## Context

ROADMAP item 10b and UI_SPECIFICATION §10 described a gallery page with albums, recent photos, external video links, search and filters, a 500 MB quota including derivatives, optimized WebP up to 2560 px with thumbnails, EXIF GPS stripped, albums as references to existing assets, and "use my own photo" as the vehicle image (ADR-022 deferred that to M10b). M5b (ADR-016) already provides private storage, the Sharp pipeline (magic bytes, 80-megapixel limit, EXIF orientation, metadata stripping, WebP ≤ 2560 px), the streamed 20 MB upload limit, the hardened content route, post-commit file deletion and a transactional quota under a per-owner lock. M10b reuses those parts rather than building a new storage layer.

## Decisions (owner, 7 Dec 2026)

1. **Photos and albums only.** No video links in M10b. External video metadata (YouTube/Vimeo) needs its own allowlist and fetch policy and is deferred.
2. **The gallery shows only photos uploaded to it.** Photos attached to records (events, expenses, tire sets, modifications, factory documents) stay with their records and do not appear in the gallery; there is no cross-linking in either direction. The record attachments quota (250 MB) and the gallery quota (500 MB) are separate.
3. **The Overview keeps the BMW image.** "Use my own photo" as the vehicle image is not built.
4. **Sort by date taken.** The capture time comes from EXIF `DateTimeOriginal`, else `DateTimeDigitized`. A photo without a plausible capture time sorts by when it was added (its Europe/Tallinn wall time). New dependency **`exif-reader@2.0.3`**, pinned exactly: the newest stable version clearing the repository's package-age policy (pnpm's one-day minimum release age, as for `sharp` in M5b and `fast-xml-parser` in M10a; published 12 Dec 2025). It is MIT-licensed, has no dependencies and parses an EXIF block that Sharp already extracted (`metadata().exif`), so no second image decoder is added.
5. **Select mode** with Add to album, Remove from album (album page) and Delete.
6. **Albums are references.** A photo can be in several albums. Deleting an album never deletes photos; deleting a photo removes it from every album.
7. **iPhone uploads.** JPEG, PNG and WebP are accepted. HEIC is refused with "HEIC photos aren't supported. Upload from your iPhone through the browser (it converts to JPEG), or export as JPEG." (Safari converts HEIC to JPEG for a file input that accepts only JPEG/PNG/WebP.) HEIC decoding is deferred.

## Implementation

- **Data (migration `0017_m10b_gallery`, additive).** `gallery_photos` (owner+vehicle composite FK to vehicles, two random UUID storage keys for the full image and the thumbnail, both sizes, SHA-256 of the full image, both dimensions, an optional caption of 1–200 characters, `taken_local`), `gallery_albums` (name 1–60, unique per vehicle ignoring case, optional `cover_photo_id`) and `gallery_album_photos` (primary key album+photo, composite FKs to both sides that cascade on the link rows only). The cover is a composite FK from the album to its own link row, so the database refuses a cover outside the album; removing a cover's link requires clearing the cover first, which the repository does in the same transaction. Forced RLS with the `mboard.owner_id` policy, web grants (no UPDATE on link rows), no worker grant. `attachments` and the records quota are untouched.
- **`taken_local` is `timestamp without time zone`.** EXIF dates are camera wall-clock time without a zone (the optional offset tags are often missing or wrong), so the value is stored as written and never converted. Ordering compares it with the upload time converted to Europe/Tallinn wall time: `coalesce(taken_local, created_at at time zone 'Europe/Tallinn')` descending, then `created_at` descending, then `id`. The keyset cursor carries both values with microseconds.
- **Capture-time plausibility.** A value before 1990-01-01 or more than one day after the server's "now" is ignored (the next candidate is tried); malformed EXIF gives no date and never fails an upload. EXIF `DateTime` (a modification time) is never used. No other EXIF field is read, stored or logged; GPS in particular is never read.
- **Processing (`SharpGalleryProcessor`, `@mboard/integrations/gallery`).** One photo per request, at most 20 MB (enforced while streaming). The type comes from magic bytes only: JPEG, PNG and WebP; HEIC/HEIF (by its `ftyp` brand) → `415 heic_unsupported`; everything else, PDFs included → `415 unsupported_type`. The image is decoded once under the pixel limit, EXIF-oriented, converted to 8-bit sRGB and capped at 2560 px; from those pixels a full WebP (quality 82, the M5b setting) and a thumbnail WebP (long edge 480 px, quality 75) are encoded, neither upscaled and neither carrying EXIF, XMP, IPTC or ICC. The original upload is never stored.
- **Quota.** 500 MB per owner across all vehicles, counting the full image and the thumbnail. Files are written first, then the row is inserted under the owner's gallery advisory lock after an exact quota check (`413 gallery_quota_exceeded`, "Your gallery is full (500 MB). Delete photos to make room."); refused or failed transactions delete the files they wrote. An early check refuses before processing when the owner is already at the quota.
- **Locking.** Every gallery mutation takes the vehicle's share lock (not archived), then the owner's gallery lock, in that order, so uploads, deletes and album changes of one owner are serialized and cannot deadlock.
- **Deletion.** Deleting photos (one, or up to 100 validated together) clears covers, removes links and rows in one transaction and deletes the files after the commit (the M5b pattern; a failed file delete leaves an orphan that `pnpm storage:verify`, which now also lists gallery keys, reports).
- **Serving.** `…/gallery/photos/{photoId}/content?size=thumb|full[&download=1]` streams through the same hardened headers as attachments (private, no-store, nosniff, sandboxing CSP, same-origin CORP, no-referrer, noindex), inline unless downloaded as "MBoard photo YYYY-MM-DD.webp" (the date taken, else the date added).
- **Page.** `/gallery` with the albums card, the photo grid (48 per page, "Show more"), the album page (`?album=`), the viewer (`?photo=`, a dialog with a fixed image area so moving between photos causes no layout jump; deep links reload into it), select mode and the upload dialog (sequential uploads with a row per file, at most 20 per batch). The "Add photo" quick action opens `/gallery?upload=1`.

## Interpretations recorded with the implementation

- The prompt's error codes are new gallery codes; the M5b attachment codes (`heic_not_supported`, `unsupported_file_type`, `409 quota_exceeded`) keep their meaning.
- Unknown or foreign photo IDs in a request body answer `400 invalid_photos` without naming which; a single-photo DELETE answers `404`. A cover outside the album answers `400 invalid_cover`; an unknown album in an upload `400 invalid_album`.
- Albums are listed by name, ignoring case.
- A deep link loads whole pages up to and including the photo, so Prev/Next work from it.
- The usage line rounds down to whole megabytes; below 1 MB it reads "Less than 1 MB used".
- Selection is limited to 100 photos (one bulk request); "Select all on this page" selects the loaded photos up to that limit.
- The gallery quota has no test override; the E2E suite stays far below 500 MB.

## Deferred (recorded, not scheduled)

- External video links (YouTube/Vimeo metadata) — needs its own allowlist and fetch policy.
- Record photos in the gallery, and gallery photos on records — the owner chose separate collections.
- "Use my own photo" as the vehicle image — the Overview keeps the BMW image.
- Favourites, search and filters — not needed for the first version.
- The storage overview in Settings (both quotas) and guest links to albums — M11.
- Real iPhone and HEIC testing on devices — M12; HEIC decoding is not planned.

## Consequences

- One additive migration and one small dependency. No change to `attachments`, existing quotas or the worker.
- Gallery files share the private storage directory with attachments; `storage:verify` knows both.
- Capture times without a zone cannot be compared exactly with upload instants; mixing them by Tallinn wall time is a documented approximation that only affects ordering.
