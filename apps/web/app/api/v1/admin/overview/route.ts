import { apiError, privateJson } from "@/lib/server/api";
import { administrationOverview } from "@/lib/server/administration";
import { currentPrincipal } from "@/lib/server/session";

/** Administrators only; a member gets the same 404 as an unknown route. */
export async function GET(): Promise<Response> {
  const principal = await currentPrincipal();
  if (!principal) return apiError(401, "unauthorized", "Sign in is required.");
  const overview = await administrationOverview(principal);
  if (!overview) return apiError(404, "not_found", "Not found.");
  return privateJson({ data: overview });
}
