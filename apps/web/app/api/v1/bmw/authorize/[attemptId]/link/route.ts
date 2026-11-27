import { BmwProviderError, decryptCredential, liveDescriptorAllowlist } from "@mboard/integrations";
import { z } from "zod";

import {
  apiError,
  invalidRequest,
  privateJson,
  rejectUntrustedMutationOrigin
} from "@/lib/server/api";
import { personalBmwAccessAllowed } from "@/lib/server/bmw-gate";
import { personalBmwConfiguration } from "@/lib/server/bmw-personal";
import { currentPrincipal } from "@/lib/server/session";
import { bmwConnectionRepository, bmwService } from "@/lib/server/services";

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
  try {
    const input = schema.parse(await request.json());
    const linkClaim = await bmwConnectionRepository.claimAuthorizationLink(
      principal.userId,
      attemptId.data
    );
    const attempt = linkClaim?.attempt;
    if (linkClaim)
      activeLinkClaim = { attemptId: linkClaim.attempt.id, token: linkClaim.claimToken };
    if (!attempt || attempt.intendedVehicleId !== input.vehicleId)
      return apiError(404, "not_found", "Authorized vehicle mapping not found.");
    const connection = await bmwConnectionRepository.getPrivateConnection(
      principal.userId,
      attempt.connectionId
    );
    if (!connection?.encryptedAccessToken)
      return apiError(409, "authorization_incomplete", "BMW authorization is incomplete.");
    const configuration = personalBmwConfiguration(async () => {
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
    });
    const accessToken = decryptCredential(
      connection.encryptedAccessToken,
      { ownerId: principal.userId, connectionId: connection.id, kind: "access_token" },
      configuration.keyring
    );
    const mappings = await configuration.provider.listVehicleMappings(accessToken);
    if (!mappings.some((mapping) => mapping.vin === input.vin && mapping.mappingType === "PRIMARY"))
      return apiError(
        403,
        "vin_not_authorized",
        "The selected VIN is not an authorized primary mapping."
      );
    const container = await bmwConnectionRepository.withContainerLock(
      principal.userId,
      connection.id,
      () =>
        configuration.provider.getOrCreateContainer(accessToken, {
          name: "MBoard owner telemetry",
          descriptors: liveDescriptorAllowlist(),
          allowCreate: input.allowCreateContainer
        })
    );
    const linked = await bmwConnectionRepository.linkVerifiedVehicle({
      ownerId: principal.userId,
      connectionId: connection.id,
      vehicleId: input.vehicleId,
      externalVin: input.vin,
      containerId: container.id
    });
    if (!linked)
      return apiError(
        409,
        "vehicle_identity_mismatch",
        "The BMW VIN does not match the selected MBoard vehicle."
      );
    await bmwService.requestSync(principal, connection.id, input.vehicleId);
    const finalized = await bmwConnectionRepository.finishAuthorizationLink({
      ownerId: principal.userId,
      attemptId: attempt.id,
      claimToken: linkClaim.claimToken,
      linked: true
    });
    if (!finalized)
      return apiError(409, "authorization_superseded", "Authorization is no longer current.");
    activeLinkClaim = null;
    return privateJson({ data: { linked: true, initialSyncRequested: true } });
  } catch (error) {
    return invalidRequest(error);
  } finally {
    if (activeLinkClaim)
      await bmwConnectionRepository.finishAuthorizationLink({
        ownerId: principal.userId,
        attemptId: activeLinkClaim.attemptId,
        claimToken: activeLinkClaim.token,
        linked: false
      });
  }
}
