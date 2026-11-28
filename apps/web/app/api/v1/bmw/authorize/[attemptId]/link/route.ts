import { BmwProviderError, decryptCredential, liveDescriptorAllowlist } from "@mboard/integrations";
import { z } from "zod";

import { apiError, privateJson, rejectUntrustedMutationOrigin } from "@/lib/server/api";
import { personalBmwAccessAllowed } from "@/lib/server/bmw-gate";
import {
  authorizationLinkClaimUnavailable,
  classifyBmwLinkError,
  writeBmwLinkDiagnostic,
  type BmwLinkFailure,
  type BmwLinkStage
} from "@/lib/server/bmw-link-diagnostics";
import { personalBmwConfiguration } from "@/lib/server/bmw-personal";
import { currentPrincipal } from "@/lib/server/session";
import { bmwConnectionRepository } from "@/lib/server/services";

const schema = z
  .object({
    vehicleId: z.uuid(),
    vin: z.string().regex(/^[A-HJ-NPR-Z0-9]{17}$/),
    allowCreateContainer: z.boolean().default(false)
  })
  .strict();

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
  let activeLinkClaim: { attemptId: string; token: string } | null = null;
  let stage: BmwLinkStage = "parse_request";
  let allowCreateContainer = false;
  const fail = (failure: BmwLinkFailure) => {
    writeBmwLinkDiagnostic(stage, failure);
    return apiError(failure.status, failure.code, failure.message);
  };
  try {
    const input = schema.parse(await request.json());
    allowCreateContainer = input.allowCreateContainer;
    stage = "claim_authorization_link";
    const linkClaim = await bmwConnectionRepository.claimAuthorizationLink({
      ownerId: principal.userId,
      attemptId: attemptId.data,
      vehicleId: input.vehicleId,
      externalVin: input.vin
    });
    const attempt = linkClaim?.attempt;
    if (linkClaim)
      activeLinkClaim = { attemptId: linkClaim.attempt.id, token: linkClaim.claimToken };
    if (!attempt || attempt.intendedVehicleId !== input.vehicleId)
      return fail(authorizationLinkClaimUnavailable());
    stage = "load_connection";
    const connection = await bmwConnectionRepository.getPrivateConnection(
      principal.userId,
      attempt.connectionId
    );
    if (!connection?.encryptedAccessToken)
      return fail({
        status: 409,
        code: "bmw_authorization_incomplete",
        message: "BMW authorization is incomplete. Check authorization again.",
        category: "authorization_failure"
      });
    stage = "configure_provider";
    const configuration = personalBmwConfiguration(async () => {
      const requestStage = stage;
      stage = "reserve_rest_budget";
      const reservation = await bmwConnectionRepository.reserveRestRequest(
        principal.userId,
        attempt.connectionId
      );
      if (!reservation.allowed)
        throw new BmwProviderError(
          "local_quota_exhausted",
          "BMW request budget is exhausted until the next UTC reset.",
          Math.ceil((reservation.resetAt.getTime() - Date.now()) / 1_000)
        );
      stage = requestStage;
    });
    stage = "decrypt_access_token";
    const accessToken = decryptCredential(
      connection.encryptedAccessToken,
      { ownerId: principal.userId, connectionId: connection.id, kind: "access_token" },
      configuration.keyring
    );
    stage = "list_vehicle_mappings";
    const mappings = await configuration.provider.listVehicleMappings(accessToken);
    stage = "validate_primary_mapping";
    if (!mappings.some((mapping) => mapping.vin === input.vin && mapping.mappingType === "PRIMARY"))
      return fail({
        status: 403,
        code: "vin_not_authorized",
        message: "The selected vehicle is not an authorized PRIMARY BMW mapping.",
        category: "authorization_failure"
      });
    stage = "claim_container_operation";
    const container = await bmwConnectionRepository.withContainerLock(
      principal.userId,
      connection.id,
      ({ reconcileOnly, markCreationDispatched, markInspectionCompleted }) => {
        stage = "inspect_or_create_container";
        return configuration.provider.getOrCreateContainer(accessToken, {
          name: "MBoard owner telemetry",
          descriptors: liveDescriptorAllowlist(),
          allowCreate: input.allowCreateContainer && !reconcileOnly,
          beforeCreateDispatch: async () => {
            stage = "claim_container_operation";
            await markCreationDispatched();
            stage = "inspect_or_create_container";
          },
          onInspectionComplete: markInspectionCompleted
        });
      }
    );
    stage = "persist_vehicle_link";
    const linked = await bmwConnectionRepository.linkVerifiedVehicle({
      ownerId: principal.userId,
      attemptId: attempt.id,
      claimToken: linkClaim.claimToken,
      connectionId: connection.id,
      vehicleId: input.vehicleId,
      externalVin: input.vin,
      containerId: container.id
    });
    if (!linked)
      return fail({
        status: 409,
        code: "vehicle_identity_mismatch",
        message: "The authorized BMW vehicle does not match the selected MBoard vehicle.",
        category: "claim_failure"
      });
    activeLinkClaim = null;
    return privateJson({ data: { linked: true, initialSyncRequested: true } });
  } catch (error) {
    return fail(classifyBmwLinkError(error, stage, { allowCreateContainer }));
  } finally {
    if (activeLinkClaim) {
      stage = "release_authorization_link";
      try {
        await bmwConnectionRepository.releaseAuthorizationLinkClaim({
          ownerId: principal.userId,
          attemptId: activeLinkClaim.attemptId,
          claimToken: activeLinkClaim.token
        });
      } catch (error) {
        writeBmwLinkDiagnostic(stage, classifyBmwLinkError(error, stage));
      }
    }
  }
}
