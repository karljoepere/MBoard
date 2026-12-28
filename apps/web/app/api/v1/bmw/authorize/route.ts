import { randomUUID } from "node:crypto";

import { DatabaseRateLimiter } from "@mboard/db";
import { BmwConnectionInUseError } from "@mboard/domain";
import { BmwProviderError, encryptCredential } from "@mboard/integrations";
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

/**
 * Asks BMW for a sign-in code. Nothing in MBoard changes before BMW has answered, and a connection
 * that works keeps its state and tokens until the new sign-in is complete (M12f).
 */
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
    if (!(await bmwConnectionRepository.canStartAuthorization(principal.userId, vehicleId)))
      return apiError(404, "not_found", "Vehicle not found.");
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
      expiresAt: authorization.expiresAt
    });
    if (!saved)
      return apiError(
        409,
        "authorization_superseded",
        "The BMW sign-in couldn't be saved because something changed meanwhile. Start it again."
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
    if (error instanceof BmwConnectionInUseError)
      return apiError(409, "bmw_connection_in_use", error.message);
    if (error instanceof BmwProviderError) {
      process.stderr.write(
        `${JSON.stringify({ level: "error", event: "bmw_sign_in_not_started", providerCode: error.code })}\n`
      );
      return ["unauthorized", "forbidden", "request_rejected"].includes(error.code)
        ? apiError(
            502,
            "bmw_sign_in_refused",
            "BMW refused to start a sign-in; nothing was changed. Check the BMW client ID in the server's settings."
          )
        : apiError(
            503,
            "bmw_unavailable",
            "BMW didn't answer, so no sign-in was started; nothing was changed. Try again in a few minutes."
          );
    }
    return invalidRequest(error);
  }
}
