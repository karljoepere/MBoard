import { createHash } from "node:crypto";

import {
  BmwProviderError,
  bmwAccountHash,
  constantTimeEqual,
  decryptCredential,
  encryptBmwTokens,
  encryptCredential
} from "@mboard/integrations";
import { z } from "zod";

import { apiError, privateJson, rejectUntrustedMutationOrigin } from "@/lib/server/api";
import { personalBmwAccessAllowed } from "@/lib/server/bmw-gate";
import { personalBmwConfiguration } from "@/lib/server/bmw-personal";
import { currentPrincipal } from "@/lib/server/session";
import { bmwConnectionRepository } from "@/lib/server/services";

/** Signed in; the page then loads the account's cars (`…/vehicles`) and links one. */
const signedIn = (intendedVehicleId: string) =>
  privateJson({ data: { status: "mapping_required", intendedVehicleId } });

/**
 * Asks BMW whether the owner has approved. After the approval the tokens are stored first, in one
 * step with the connection's new state; until then nothing changes (M12f).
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
  if (claim.kind === "not_pending") {
    // The tokens may be stored although the page never got that answer.
    const attempt = await bmwConnectionRepository.getAuthorizationAttempt(
      principal.userId,
      attemptId.data
    );
    if (attempt?.status === "authorized") return signedIn(attempt.intendedVehicleId);
    return apiError(409, "authorization_not_pending", "This BMW sign-in is no longer open.");
  }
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
            retryAfterSeconds: attempt.pollIntervalSeconds + result.slowDownSeconds,
            unanswered: result.unanswered === true
          }
        },
        { status: 202 }
      );
    }
    if (!constantTimeEqual(result.gcid, configuration.streamingUsername))
      throw new BmwProviderError(
        "account_mismatch",
        "This BMW account isn't the one in the server's settings (BMW_STREAMING_USERNAME). The connection wasn't changed."
      );
    const installed = await bmwConnectionRepository.completeAuthorization({
      ownerId: principal.userId,
      attemptId: attempt.id,
      claimToken: claim.claimToken,
      connectionId: attempt.connectionId,
      encryptedClientId: encryptCredential(
        configuration.clientId,
        { ...credentialContext, kind: "client_id" },
        configuration.keyring
      ),
      encryptedStreamingUsername: encryptCredential(
        configuration.streamingUsername,
        { ...credentialContext, kind: "streaming_username" },
        configuration.keyring
      ),
      personalOwnerHash: createHash("sha256")
        .update(principal.email.trim().toLowerCase())
        .digest("hex"),
      externalAccountHash: bmwAccountHash(result.gcid),
      ...encryptBmwTokens(result, credentialContext, configuration.keyring)
    });
    if (!installed)
      return apiError(409, "authorization_superseded", "Authorization is no longer current.");
    return signedIn(attempt.intendedVehicleId);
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
