import { DatabaseRateLimiter } from "@mboard/db";
import { z } from "zod";

import { apiError, privateJson, rejectUntrustedMutationOrigin } from "@/lib/server/api";
import { personalBmwAccessAllowed } from "@/lib/server/bmw-gate";
import {
  authorizationLinkClaimUnavailable,
  classifyBmwLinkError,
  writeBmwLinkDiagnostic,
  type BmwLinkStage
} from "@/lib/server/bmw-link-diagnostics";
import { budgetedBmwConfiguration, mappingAccessToken } from "@/lib/server/bmw-mapping";
import { database } from "@/lib/server/database";
import { currentPrincipal } from "@/lib/server/session";
import { bmwConnectionRepository } from "@/lib/server/services";

/**
 * M12f: the cars of the BMW account that was just signed in to. It changes nothing in MBoard, so it
 * can be repeated without a new sign-in until a car is linked.
 */
export async function POST(
  request: Request,
  context: { params: Promise<{ attemptId: string }> }
): Promise<Response> {
  const principal = await currentPrincipal();
  if (!principal) return apiError(401, "unauthorized", "Sign in is required.");
  const originRejection = rejectUntrustedMutationOrigin(request);
  if (originRejection) return originRejection;
  if (!personalBmwAccessAllowed(principal))
    return apiError(
      403,
      "personal_bmw_disabled",
      "Personal BMW access is not enabled for this account."
    );
  const attemptId = z.uuid().safeParse((await context.params).attemptId);
  if (!attemptId.success) return apiError(400, "invalid_request", "Invalid authorization attempt.");
  let stage: BmwLinkStage = "load_connection";
  try {
    const attempt = await bmwConnectionRepository.getAuthorizationAttempt(
      principal.userId,
      attemptId.data
    );
    if (!attempt) return apiError(404, "not_found", "Authorization attempt not found.");
    const connection = await bmwConnectionRepository.getPrivateConnection(
      principal.userId,
      attempt.connectionId
    );
    if (
      attempt.status !== "authorized" ||
      connection?.status !== "mapping_required" ||
      connection.stateVersion !== attempt.expectedConnectionStateVersion
    ) {
      const { status, code, message } = authorizationLinkClaimUnavailable();
      return apiError(status, code, message);
    }
    const allowed = await new DatabaseRateLimiter(database.db).take({
      key: principal.userId,
      bucket: "bmw-vehicle-list",
      max: 10,
      windowSeconds: 60 * 60
    });
    if (!allowed)
      return apiError(429, "rate_limited", "Loading the vehicles is temporarily limited.");
    stage = "configure_provider";
    const configuration = budgetedBmwConfiguration(principal.userId, connection.id);
    stage = "decrypt_access_token";
    const accessToken = await mappingAccessToken({
      ownerId: principal.userId,
      connection,
      configuration
    });
    stage = "list_vehicle_mappings";
    const mappings = await configuration.provider.listVehicleMappings(accessToken);
    return privateJson({ data: { mappings, intendedVehicleId: attempt.intendedVehicleId } });
  } catch (error) {
    const failure = classifyBmwLinkError(error, stage);
    writeBmwLinkDiagnostic(stage, failure);
    return apiError(failure.status, failure.code, failure.message);
  }
}
