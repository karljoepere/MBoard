import "server-only";

import {
  ATTACHMENT_MAX_BYTES,
  CARDATA_ARCHIVE_MAX_BYTES,
  FACTORY_OPTION_GROUP_LABELS,
  factoryFactGroups,
  type FactoryErrorCode,
  type FactorySpecificationView
} from "@mboard/domain";

import { apiError } from "./api";
import { attachmentView, readBoundedBody, UPLOAD_BODY_OVERHEAD_BYTES } from "./attachment-http";
import type { AttachmentRecord } from "@mboard/domain";

const FACTORY_ERRORS: Record<FactoryErrorCode, { status: number; message: string }> = {
  not_found: { status: 404, message: "Not found." },
  vehicle_vin_missing: { status: 422, message: "Add the VIN in My Garage first." },
  archive_vin_mismatch: {
    status: 422,
    message: "This archive belongs to a different car: its VIN does not match this vehicle."
  },
  invalid_archive: {
    status: 400,
    message:
      "This file is not a BMW CarData archive. Download the XML archive from the MyBMW portal (BMW CarData) and try again."
  },
  archive_too_large: { status: 413, message: "The archive file can be at most 5 MB." },
  invalid_fact_key: { status: 400, message: "Unknown factory fact." },
  invalid_fact_value: {
    status: 400,
    message:
      "Check the values: up to 120 characters, dates as a full date, and power and doors as whole numbers."
  },
  invalid_fact_code: { status: 400, message: "A code can have at most 10 characters." },
  invalid_custom_label: {
    status: 400,
    message: "Give each own field a label of up to 40 characters."
  },
  duplicate_custom_label: { status: 409, message: "Two own fields cannot have the same label." },
  duplicate_fact_edit: { status: 400, message: "A field was sent twice." },
  too_many_custom_facts: { status: 400, message: "Up to 10 own fields can be added." },
  invalid_source: { status: 400, message: "Choose BMW AIR report or Own entry as the source." },
  invalid_option_code: {
    status: 400,
    message:
      "An option code has four letters or digits, or three on older cars (210 is saved as 0210)."
  },
  invalid_option_name: { status: 400, message: "Enter a name of up to 120 characters." },
  option_name_required: {
    status: 400,
    message: "This code isn't in the catalogue, so it needs a name."
  },
  option_exists: { status: 409, message: "This option code is already listed." },
  too_many_options: { status: 400, message: "Add at most 100 option codes at once." },
  quota_exceeded: { status: 409, message: "There is not enough storage left for the image." },
  picture_too_large: { status: 413, message: "The picture can be at most 20 MB." },
  picture_type: { status: 415, message: "Choose a PNG or WebP picture." },
  picture_unreadable: { status: 415, message: "The picture could not be read." },
  picture_dimensions: {
    status: 413,
    message: "The picture has too many pixels (at most 80 megapixels)."
  },
  picture_not_transparent: {
    status: 422,
    message: "This picture has no transparent background, so it can't be used here."
  },
  file_deletion_confirmation_required: {
    status: 409,
    message: "The image is not attached anywhere else. Confirm that the file should be deleted."
  }
};

export function factoryErrorResponse(code: FactoryErrorCode): Response {
  const { status, message } = FACTORY_ERRORS[code];
  return apiError(status, code, message);
}

export function vehicleImageUrl(vehicleId: string, attachmentId: string): string {
  return `/api/v1/vehicles/${vehicleId}/attachments/${attachmentId}/content`;
}

/** The browser-facing factory specification (never owner IDs or storage keys). */
export function factoryView(view: FactorySpecificationView, documents: AttachmentRecord[]) {
  return {
    vehicle: view.vehicle,
    hero: view.hero,
    empty: view.empty,
    factGroups: factoryFactGroups(view.facts, view.vehicle.vin),
    facts: view.facts.map((fact) => ({
      key: fact.key,
      label: fact.label,
      value: fact.value,
      code: fact.code,
      rawValue: fact.rawValue,
      source: fact.source
    })),
    options: view.options.map((option) => ({
      ...option,
      groupLabel: FACTORY_OPTION_GROUP_LABELS[option.group]
    })),
    image: view.image
      ? {
          attachmentId: view.image.attachmentId,
          source: view.image.source,
          contentUrl: vehicleImageUrl(view.vehicle.id, view.image.attachmentId)
        }
      : null,
    documents: documents.map(attachmentView)
  };
}

export type ParsedFactoryUpload =
  { ok: true; bytes: Uint8Array } | { ok: false; response: Response };

/** The CarData archive, at most 5 MB. */
export function parseArchiveUpload(request: Request): Promise<ParsedFactoryUpload> {
  return parseFactoryUpload(request, "archive", CARDATA_ARCHIVE_MAX_BYTES, "archive_too_large");
}

/** The owner's own car picture (M12i), at most 20 MB as every upload. */
export function parsePictureUpload(request: Request): Promise<ParsedFactoryUpload> {
  return parseFactoryUpload(request, "picture", ATTACHMENT_MAX_BYTES, "picture_too_large");
}

/** Reads a multipart upload with one `file` field within its limit while it streams. */
async function parseFactoryUpload(
  request: Request,
  noun: "archive" | "picture",
  limit: number,
  tooLarge: FactoryErrorCode
): Promise<ParsedFactoryUpload> {
  const contentType = request.headers.get("content-type") ?? "";
  if (!/^multipart\/form-data;\s*boundary=/i.test(contentType))
    return {
      ok: false,
      response: apiError(400, "invalid_request", `Send the ${noun} as multipart form data.`)
    };
  const body = await readBoundedBody(
    request.body,
    request.headers.get("content-length"),
    limit + UPLOAD_BODY_OVERHEAD_BYTES
  );
  if (!body.ok)
    return {
      ok: false,
      response:
        body.reason === "too_large"
          ? factoryErrorResponse(tooLarge)
          : apiError(400, "invalid_request", "A file is required.")
    };
  let form: FormData;
  try {
    form = await new Response(body.bytes, { headers: { "content-type": contentType } }).formData();
  } catch {
    return { ok: false, response: apiError(400, "invalid_request", "The upload was malformed.") };
  }
  const files = form.getAll("file");
  const file = files[0];
  if (files.length !== 1 || !(file instanceof File))
    return { ok: false, response: apiError(400, "invalid_request", `Send one ${noun} file.`) };
  if (file.size > limit) return { ok: false, response: factoryErrorResponse(tooLarge) };
  return { ok: true, bytes: new Uint8Array(await file.arrayBuffer()) };
}
