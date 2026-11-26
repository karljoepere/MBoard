import { createHash } from "node:crypto";

import { BmwProviderError, decryptCredential, encryptCredential } from "@mboard/integrations";
import { z } from "zod";

import { apiError, privateJson, rejectUntrustedMutationOrigin } from "@/lib/server/api";
import { personalBmwAccessAllowed } from "@/lib/server/bmw-gate";
import { personalBmwConfiguration } from "@/lib/server/bmw-personal";
import { currentPrincipal } from "@/lib/server/session";
import { bmwConnectionRepository } from "@/lib/server/services";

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
  const attempt = await bmwConnectionRepository.getAuthorizationAttempt(
    principal.userId,
    attemptId.data
  );
  if (!attempt) return apiError(404, "not_found", "Authorization attempt not found.");
  if (attempt.status !== "pending")
    return apiError(409, "authorization_not_pending", "Authorization is no longer pending.");
  const now = new Date();
  if (attempt.expiresAt <= now) {
    await bmwConnectionRepository.markAuthorizationAttempt(
      principal.userId,
      attempt.id,
      "expired",
      now
    );
    return apiError(410, "authorization_expired", "BMW authorization expired.");
  }
  const nextPollAt = attempt.lastPolledAt
    ? new Date(attempt.lastPolledAt.getTime() + attempt.pollIntervalSeconds * 1_000)
    : null;
  if (nextPollAt && nextPollAt > now)
    return apiError(429, "poll_too_soon", "Wait for the displayed polling interval.");
  const configuration = personalBmwConfiguration();
  const credentialContext = { ownerId: principal.userId, connectionId: attempt.connectionId };
  try {
    const result = await configuration.provider.pollDeviceAuthorization(
      {
        deviceCode: decryptCredential(
          attempt.encryptedDeviceCode,
          { ...credentialContext, kind: "device_code" },
          configuration.keyring
        ),
        codeVerifier: decryptCredential(
          attempt.encryptedCodeVerifier,
          { ...credentialContext, kind: "code_verifier" },
          configuration.keyring
        ),
        expiresAt: attempt.expiresAt
      },
      now
    );
    await bmwConnectionRepository.touchAuthorizationAttempt(principal.userId, attempt.id, now);
    if ("pending" in result) {
      return privateJson(
        {
          data: {
            status: "pending",
            retryAfterSeconds: attempt.pollIntervalSeconds + result.slowDownSeconds
          }
        },
        { status: 202 }
      );
    }
    const mappings = await configuration.provider.listVehicleMappings(result.accessToken);
    await bmwConnectionRepository.storeAuthorizedTokens({
      ownerId: principal.userId,
      connectionId: attempt.connectionId,
      externalAccountHash: createHash("sha256").update(result.gcid).digest("hex"),
      encryptedAccessToken: encryptCredential(
        result.accessToken,
        { ...credentialContext, kind: "access_token" },
        configuration.keyring
      ),
      encryptedIdToken: encryptCredential(
        result.idToken,
        { ...credentialContext, kind: "id_token" },
        configuration.keyring
      ),
      encryptedRefreshToken: encryptCredential(
        result.refreshToken,
        { ...credentialContext, kind: "refresh_token" },
        configuration.keyring
      ),
      accessTokenExpiresAt: result.accessTokenExpiresAt,
      idTokenExpiresAt: result.idTokenExpiresAt,
      refreshTokenExpiresAt: result.refreshTokenExpiresAt
    });
    await bmwConnectionRepository.markAuthorizationAttempt(
      principal.userId,
      attempt.id,
      "authorized",
      now
    );
    return privateJson({
      data: { status: "mapping_required", mappings, intendedVehicleId: attempt.intendedVehicleId }
    });
  } catch (error) {
    if (error instanceof BmwProviderError) {
      const status =
        error.code === "access_denied"
          ? "denied"
          : error.code === "expired_token"
            ? "expired"
            : "failed";
      await bmwConnectionRepository.markAuthorizationAttempt(
        principal.userId,
        attempt.id,
        status,
        now
      );
      return apiError(
        error.code === "access_denied" ? 403 : error.code === "expired_token" ? 410 : 502,
        `bmw_${error.code}`,
        error.message
      );
    }
    return apiError(502, "bmw_authorization_failed", "BMW authorization could not be completed.");
  }
}
