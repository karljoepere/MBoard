/** Presentation helpers for attachments (pure; shared by server pages and client components). */
import { MEGABYTE } from "@mboard/domain";

/** "12.4 MB", "850 KB", "1 byte" — binary units, labelled MB/KB as in the quota and limit. */
export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} byte${bytes === 1 ? "" : "s"}`;
  if (bytes < MEGABYTE) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  const megabytes = bytes / MEGABYTE;
  const rounded = megabytes >= 100 ? Math.round(megabytes) : Math.round(megabytes * 10) / 10;
  return `${rounded.toLocaleString("en-GB", { maximumFractionDigits: 1 })} MB`;
}

/** "12.4 MB of 250 MB used". */
export function usageLine(usedBytes: number, quotaBytes: number): string {
  return `${usedBytes === 0 ? "0 MB" : formatBytes(usedBytes)} of ${formatBytes(quotaBytes)} used`;
}

export function attachmentKindLabel(kind: "document" | "image"): string {
  return kind === "document" ? "PDF" : "Image";
}

/** Dialog text for a record deletion that also deletes files attached nowhere else. */
export function deletedFilesText(count: number): string | null {
  if (count === 0) return null;
  return count === 1
    ? "1 attached file that is not attached anywhere else will be deleted too."
    : `${count} attached files that are not attached anywhere else will be deleted too.`;
}

/** Upload error messages shown next to the upload control. */
export function uploadErrorMessage(
  code: string,
  serverMessage: string | undefined,
  usage: { usedBytes: number; quotaBytes: number } | null
): string {
  switch (code) {
    case "file_too_large":
      return "This file is too large. Files can be at most 20 MB.";
    case "quota_exceeded":
      return usage
        ? `There is not enough storage left for this file (${usageLine(usage.usedBytes, usage.quotaBytes)}).`
        : "There is not enough storage left for this file.";
    case "heic_not_supported":
      return "HEIC isn't supported — please export the photo as JPEG";
    case "unsupported_file_type":
      return "This file type isn't supported. Attach a PDF, JPEG, PNG or WebP file.";
    case "image_required":
      return "Photos must be images. Attach a JPEG, PNG or WebP file.";
    case "invalid_pdf":
      return "This file isn't a valid PDF.";
    case "invalid_image":
      return "This image couldn't be read. Try exporting it again as JPEG or PNG.";
    case "image_dimensions_too_large":
      return "This image has too many pixels. Resize it below 80 megapixels and try again.";
    case "empty_file":
      return "This file is empty.";
    case "network":
      return "The upload could not be sent. Check your connection and try again.";
    default:
      return serverMessage ?? "The file could not be attached. Try again.";
  }
}
