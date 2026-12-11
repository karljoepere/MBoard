import { zipStream } from "@mboard/integrations/zip";

import { apiError } from "@/lib/server/api";
import { contentDisposition, privateFileHeaders } from "@/lib/server/attachment-http";
import {
  acquireExportSlot,
  exportOutcomeCookie,
  webStreamOf,
  type ExportOutcome
} from "@/lib/server/export-http";
import { dataExportService, fileStorage } from "@/lib/server/services";
import { currentPrincipal } from "@/lib/server/session";

export const dynamic = "force-dynamic";

/** "Download all my data" (M11a, ADR-024): the signed-in owner's whole data as one ZIP. */
export async function GET(request: Request): Promise<Response> {
  const principal = await currentPrincipal();
  if (!principal) return apiError(401, "unauthorized", "Sign in is required.");

  const withOutcome = (response: Response, outcome: ExportOutcome) => {
    const cookie = exportOutcomeCookie(request, outcome);
    if (cookie) response.headers.append("set-cookie", cookie);
    return response;
  };

  const release = acquireExportSlot(principal.userId);
  if (!release)
    return withOutcome(
      apiError(429, "export_in_progress", "Your export is already being prepared."),
      "export_in_progress"
    );
  try {
    // The database read is complete (and its transaction over) before the first byte is sent.
    const plan = await dataExportService.prepare(principal);
    const zip = zipStream({
      modifiedAt: plan.exportedAt,
      textEntries: plan.textEntries,
      files: plan.files,
      open: (key) => fileStorage.readStream(key),
      lastEntry: (missingPaths) => plan.manifest(missingPaths)
    });
    // The stream closes when the download finishes, fails or is abandoned; each frees the slot.
    zip.once("close", release);
    zip.once("error", () => console.warn("[mboard] export.stream_failed"));
    const abandon = () => zip.destroy();
    request.signal.addEventListener("abort", abandon, { once: true });
    if (request.signal.aborted) abandon();
    return withOutcome(
      new Response(webStreamOf(zip), {
        headers: privateFileHeaders(
          "application/zip",
          contentDisposition("attachment", plan.filename)
        )
      }),
      "ok"
    );
  } catch {
    release();
    console.warn("[mboard] export.failed");
    return withOutcome(
      apiError(500, "export_failed", "The export could not be prepared. Try again."),
      "failed"
    );
  }
}

/** Next.js would otherwise answer HEAD by running GET, which would start an unread export. */
export function HEAD(): Response {
  return new Response(null, { status: 405, headers: { allow: "GET" } });
}
