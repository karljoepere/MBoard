# History import file format (version 1)

The one-off history importer (Milestone 5c, ADR-017) reads one UTF-8 JSON file and the document files it lists. This page describes format version 1. The example below is synthetic. The owner's real import file and invoices stay in the ignored `private/` directory and are never committed, uploaded or shared.

## Running the importer

```powershell
# Dry run (default): validates everything, prints the plan, writes nothing.
pnpm.cmd import:history -- --file private/history-import.json --owner-email <your email>

# Import: all records in one transaction; files are removed again if it fails.
pnpm.cmd import:history -- --file private/history-import.json --owner-email <your email> --apply
```

- `--allow-unlinked` imports a work item whose catalogue schedule is missing without a schedule link (listed as a warning) instead of refusing the import.
- The importer reads `.env.local` like the other CLIs, uses the application database role and the owner's RLS context, and refuses `APP_ENV=production`.
- Create the vehicle's maintenance schedules first: work items link to the single **active** schedule with the given catalogue key. Action items are entered by hand; the importer does not handle them.
- Exit code 0 means success (the dry run may print warnings); anything else means nothing was written.
- Re-running a completed import reports every record as "already imported" and changes nothing. A record whose key exists with different content is an error, and so is a different acquisition value already stored on the vehicle.

## Top level

| Field | Type | Rules |
|---|---|---|
| `format` | `"mboard-history-import"` | required literal |
| `version` | `1` | required literal |
| `vehicle` | object | required; see below |
| `documents` | array | optional (default `[]`), ≤ 200 |
| `events` | array | optional (default `[]`), ≤ 500 |
| `expenses` | array | standalone expenses; optional (default `[]`), ≤ 1000 |

Unknown fields are rejected everywhere. The file itself may be at most 5 MB. Error messages name the JSON path and the rule, never a value from the file.

## `vehicle`

| Field | Type | Rules |
|---|---|---|
| `vin` | string | 17 characters (`A–Z` without I, O, Q, and digits; case-insensitive); must match an **active vehicle of the given owner** |
| `acquisition` | object | optional: `date` (`YYYY-MM-DD`, required), `odometerKm` (integer ≥ 0 or `null`), `priceCents` (integer ≥ 0 or `null`), `note` (≤ 500 characters or `null`) |

Acquisition values fill the vehicle's acquisition date, odometer and price only where MBoard does not know them yet. An identical stored value is a no-op, and a different stored value is an error (never overwritten). `null` or an omitted value leaves the field unchanged. The `note` is printed in the dry run only and never stored. The purchase price is never a running cost.

## `documents[]`

| Field | Type | Rules |
|---|---|---|
| `key` | string | 1–100 characters, trimmed, no control characters; unique among documents |
| `path` | string | relative to the import file's directory and inside it (no absolute paths or `..`) |
| `sha256` | string | 64 hexadecimal characters; the file must match **before anything is written** |
| `displayName` | string | 5–120 characters, trimmed; sanitized like an upload (extension forced to `.pdf`/`.webp`) |

Each document must be referenced by at least one record, and the same file may not be listed twice. Uploads go through the normal attachment service (PDF, JPEG, PNG or WebP by magic bytes, at most 20 MB, the 250 MB owner quota and image processing). One document key becomes **one** attachment linked to every event and expense that references it. On a re-run a file already stored for the vehicle (same stored SHA-256) is linked, not uploaded again.

## `events[]`

| Field | Type | Rules |
|---|---|---|
| `key` | string | 1–100 characters; unique across all events and expenses |
| `ownership` | `"owner"` \| `"previous_owner"` | previous-owner jobs are history only |
| `date` | `YYYY-MM-DD` | earliest possible date; not in the future |
| `dateLatest` | `YYYY-MM-DD` \| `null` | latest possible date, ≥ `date`; `null` = exact day |
| `odometerKm` | integer 0–9,999,999 \| `null` | stored on the event only; never creates an odometer reading |
| `odometerPrecision` | `"exact"` \| `"approximate"` \| `null` | `null` exactly when `odometerKm` is `null` |
| `performer` | string ≤ 120 \| `null` | trimmed |
| `coverage` | `"none"` \| `"warranty"` \| `"insurance"` | covered work records no €0 expense |
| `source` | `"invoice"` \| `"bmw_service_report"` \| `"bank_record"` \| `"owner_record"` | |
| `sourceReference` | string ≤ 120 \| `null` | for example an invoice number; trimmed, no control characters |
| `notes` | string 1–2000 \| `null` | |
| `workItems` | array (1–50) | `{ "description": 1–300 characters, "schedule": <catalogue key> \| null }`; imported as performed |
| `expenses` | array (≤ 20) | optional; expense objects, see below |
| `documents` | array of document keys (≤ 20) | optional |

A previous-owner event has no expenses and no schedule links (`schedule` must be `null`). The catalogue keys are those of the built-in maintenance catalogue (`engine_oil_filter`, `spark_plugs`, `brake_fluid`, `transmission_fluid`, `differential_oil`, `air_filter`, `cabin_filter`, `engine_coolant`, `auxiliary_coolant`, `belts_tensioners`, `brake_pads`, `brake_discs`, `other`). A work item with a key links to the vehicle's single active schedule with that key. Without one the import is refused unless `--allow-unlinked` is given. The dry run warns when a previous-owner job is dated after the acquisition date or an owner job before it.

## Expenses (`expenses[]` and `events[].expenses[]`)

| Field | Type | Rules |
|---|---|---|
| `key` | string | unique across all events and expenses |
| `date` | `YYYY-MM-DD` | standalone: required. Event expense: optional, default the event's `date` |
| `dateLatest` | `YYYY-MM-DD` \| `null` | standalone: required. Event expense: optional; when `date` is omitted it defaults to the event's `dateLatest`, otherwise to `null` |
| `category` | expense category | `fuel`, `maintenance`, `repairs`, `wheels_tires`, `modifications`, `insurance`, `taxes_fees`, `detailing`, `track_days`, `other` |
| `amountCents` | integer 0–1,000,000,000 \| `null` | EUR cents; `null` = unknown (never zero) |
| `amountPrecision` | `"exact"` \| `"approximate"` | `approximate` needs an amount |
| `description` | string 1–200 \| `null` | |
| `source` | import source | standalone: required; event expense: optional, default the event's |
| `sourceReference` | string ≤ 120 \| `null` | standalone: required; event expense: optional, default the event's |
| `documents` | array of document keys | optional |

One expense per job by default. Several expenses on one event only for different categories or a separately bought part; there is no allocation. Tyre sets and modifications are plain expenses (`wheels_tires`, `modifications`, `other`).

## Synthetic example

```json
{
  "format": "mboard-history-import",
  "version": 1,
  "vehicle": {
    "vin": "SYNTHVNA000000001",
    "acquisition": {
      "date": "2025-10-15",
      "odometerKm": 60000,
      "priceCents": 4500000,
      "note": "Synthetic: bought from a dealer"
    }
  },
  "documents": [
    {
      "key": "report",
      "path": "docs/service-report.pdf",
      "sha256": "0000000000000000000000000000000000000000000000000000000000000000",
      "displayName": "Synthetic service report"
    },
    {
      "key": "invoice-1001",
      "path": "docs/invoice-1001.pdf",
      "sha256": "1111111111111111111111111111111111111111111111111111111111111111",
      "displayName": "Synthetic invoice 1001"
    }
  ],
  "events": [
    {
      "key": "po-2020-06",
      "ownership": "previous_owner",
      "date": "2020-06-01",
      "dateLatest": "2020-06-30",
      "odometerKm": 32000,
      "odometerPrecision": "approximate",
      "performer": "Synthetic Dealer",
      "coverage": "warranty",
      "source": "bmw_service_report",
      "sourceReference": null,
      "notes": null,
      "workItems": [{ "description": "Synthetic warranty repair", "schedule": null }],
      "documents": ["report"]
    },
    {
      "key": "own-2025-11-06",
      "ownership": "owner",
      "date": "2025-11-06",
      "dateLatest": null,
      "odometerKm": 61500,
      "odometerPrecision": "exact",
      "performer": "Synthetic Workshop",
      "coverage": "none",
      "source": "invoice",
      "sourceReference": "Synthetic invoice 1001",
      "notes": null,
      "workItems": [
        { "description": "Synthetic engine oil and filter", "schedule": "engine_oil_filter" },
        { "description": "Synthetic wiper blades", "schedule": null }
      ],
      "expenses": [
        {
          "key": "own-2025-11-06-service",
          "category": "maintenance",
          "amountCents": 104000,
          "amountPrecision": "exact",
          "description": "Synthetic service",
          "documents": ["invoice-1001"]
        }
      ],
      "documents": ["invoice-1001"]
    }
  ],
  "expenses": [
    {
      "key": "registration-fee",
      "date": "2025-10-20",
      "dateLatest": null,
      "category": "taxes_fees",
      "amountCents": 5000,
      "amountPrecision": "exact",
      "description": "Synthetic registration fee",
      "source": "bank_record",
      "sourceReference": null
    },
    {
      "key": "tyres-2025-spring",
      "date": "2025-03-01",
      "dateLatest": "2025-05-31",
      "category": "wheels_tires",
      "amountCents": 80000,
      "amountPrecision": "approximate",
      "description": "Synthetic tyre set",
      "source": "owner_record",
      "sourceReference": null
    }
  ]
}
```

(The example's `sha256` values are placeholders; a real file lists the actual SHA-256 of each document, for example from `Get-FileHash -Algorithm SHA256`.)

## Output

The importer prints the vehicle model, the acquisition plan, counts (events by ownership, work items linked/unlinked, expenses with the recorded total, documents to upload/already stored and links new/existing), then one line per record (key, date as displayed, performer, amount, status) and any warnings or errors. It never prints document contents. Audit entries name only record kinds and categories, never file names.
