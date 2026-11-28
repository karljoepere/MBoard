import { createHash, randomUUID } from "node:crypto";

import { DatabaseRateLimiter } from "@mboard/db";
import { encryptCredential } from "@mboard/integrations";
import { z } from "zod";

import {
  apiError,
  invalidRequest,
  privateJson,
  rejectUntrustedMutationOrigin
} from "@/lib/server/api";
import { personalBmwAccessAllowed } from "@/lib/server/bmw-gate";
import { personalBmwConfiguration } from "@/lib/server/bmw-personal";
import { database } from "@/lib/server/database";
import { currentPrincipal } from "@/lib/server/session";
import { bmwConnectionRepository } from "@/lib/server/services";

const schema = z.object({ vehicleId: z.uuid() }).strict();

export async function POST(request: Request): Promise<Response> {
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
  try {
    const { vehicleId } = schema.parse(await request.json());
    const allowed = await new DatabaseRateLimiter(database.db).take({
      key: principal.userId,
      bucket: "bmw-authorization",
      max: 3,
      windowSeconds: 60 * 60
    });
    if (!allowed)
      return apiError(429, "rate_limited", "BMW authorization attempts are temporarily limited.");
    const configuration = personalBmwConfiguration();
    const connectionId =
      (await bmwConnectionRepository.getPersonalConnectionId(principal.userId)) ?? randomUUID();
    const context = { ownerId: principal.userId, connectionId };
    const connection = await bmwConnectionRepository.createPersonalConnection({
      connectionId,
      ownerId: principal.userId,
      vehicleId,
      encryptedClientId: encryptCredential(
        configuration.clientId,
        { ...context, kind: "client_id" },
        configuration.keyring
      ),
      encryptedStreamingUsername: encryptCredential(
        configuration.streamingUsername,
        { ...context, kind: "streaming_username" },
        configuration.keyring
      ),
      personalOwnerHash: createHash("sha256")
        .update(principal.email.trim().toLowerCase())
        .digest("hex")
    });
    if (!connection) return apiError(404, "not_found", "Vehicle not found.");
    const authorization = await configuration.provider.initiateDeviceAuthorization();
    const attemptId = randomUUID();
    const saved = await bmwConnectionRepository.saveAuthorizationAttempt({
      id: attemptId,
      ownerId: principal.userId,
      connectionId,
      vehicleId,
      encryptedDeviceCode: encryptCredential(
        authorization.deviceCode,
        { ...context, kind: "device_code" },
        configuration.keyring
      ),
      encryptedCodeVerifier: encryptCredential(
        authorization.codeVerifier,
        { ...context, kind: "code_verifier" },
        configuration.keyring
      ),
      encryptedUserCode: encryptCredential(
        authorization.userCode,
        { ...context, kind: "user_code" },
        configuration.keyring
      ),
      verificationUri: authorization.verificationUri,
      pollIntervalSeconds: authorization.pollIntervalSeconds,
      expiresAt: authorization.expiresAt,
      expectedStateVersion: connection.stateVersion
    });
    if (!saved)
      return apiError(
        409,
        "authorization_superseded",
        "BMW authorization was cancelled before it could be saved."
      );
    return privateJson(
      {
        data: {
          attemptId,
          userCode: authorization.userCode,
          verificationUri: authorization.verificationUri,
          pollIntervalSeconds: authorization.pollIntervalSeconds,
          expiresAt: authorization.expiresAt
        }
      },
      { status: 201 }
    );
  } catch (error) {
    return invalidRequest(error);
  }
}
