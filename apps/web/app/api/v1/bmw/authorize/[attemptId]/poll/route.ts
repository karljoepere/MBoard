import { createHash, timingSafeEqual } from "node:crypto";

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
  const now = new Date();
  const claim = await bmwConnectionRepository.claimAuthorizationPoll(
    principal.userId,
    attemptId.data,
    now
  );
  if (claim.kind === "missing")
    return apiError(404, "not_found", "Authorization attempt not found.");
  if (claim.kind === "expired")
    return apiError(410, "authorization_expired", "BMW authorization expired.");
  if (claim.kind === "not_pending")
    return apiError(409, "authorization_not_pending", "Authorization is no longer pending.");
  if (claim.kind === "too_soon")
    return apiError(429, "poll_too_soon", "Wait for the displayed polling interval.");
  const attempt = claim.attempt;
  if (!attempt.encryptedDeviceCode || !attempt.encryptedCodeVerifier) {
    await bmwConnectionRepository.markAuthorizationAttempt(
      principal.userId,
      attempt.id,
      "failed",
      now
    );
    return apiError(409, "authorization_incomplete", "Authorization credentials are unavailable.");
  }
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
    if ("pending" in result) {
      const pendingRecorded = await bmwConnectionRepository.finishAuthorizationPending({
        ownerId: principal.userId,
        attemptId: attempt.id,
        claimToken: claim.claimToken,
        slowDownSeconds: result.slowDownSeconds,
        now
      });
      if (!pendingRecorded)
        return apiError(409, "authorization_superseded", "Authorization is no longer current.");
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
    const actual = Buffer.from(result.gcid);
    const expected = Buffer.from(configuration.streamingUsername);
    if (actual.length !== expected.length || !timingSafeEqual(actual, expected))
      throw new BmwProviderError(
        "unauthorized",
        "BMW account identity did not match the configured streaming identity."
      );
    const restConfiguration = personalBmwConfiguration(async () => {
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
    const mappings = await restConfiguration.provider.listVehicleMappings(result.accessToken);
    const installed = await bmwConnectionRepository.completeAuthorization({
      ownerId: principal.userId,
      attemptId: attempt.id,
      claimToken: claim.claimToken,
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
    if (!installed)
      return apiError(409, "authorization_superseded", "Authorization is no longer current.");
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
