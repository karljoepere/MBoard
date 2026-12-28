import { randomUUID } from "node:crypto";

import type { BmwConnectionRepository } from "../src/bmw-repositories";

type CredentialKind =
  | "client_id"
  | "streaming_username"
  | "access_token"
  | "id_token"
  | "refresh_token"
  | "device_code"
  | "code_verifier"
  | "user_code";

type SignIn = {
  ownerId: string;
  vehicleId: string;
  connectionId: string;
  personalOwnerHash: string;
  /** Default: a readable placeholder; nothing here is a real credential. */
  encrypt?: (kind: CredentialKind) => string;
  externalAccountHash?: string;
};

const placeholder = (kind: CredentialKind) => `synthetic-${kind}`;

/** What the authorize route stores after BMW answered with a device code. */
export async function startSignIn(connections: BmwConnectionRepository, input: SignIn) {
  const encrypt = input.encrypt ?? placeholder;
  const attemptId = randomUUID();
  const attempt = await connections.saveAuthorizationAttempt({
    id: attemptId,
    ownerId: input.ownerId,
    connectionId: input.connectionId,
    vehicleId: input.vehicleId,
    encryptedDeviceCode: encrypt("device_code"),
    encryptedCodeVerifier: encrypt("code_verifier"),
    encryptedUserCode: encrypt("user_code"),
    verificationUri: "https://customer.bmwgroup.com/device",
    pollIntervalSeconds: 5,
    expiresAt: new Date(Date.now() + 20 * 60_000)
  });
  if (!attempt) throw new Error("The synthetic sign-in was not saved.");
  return attemptId;
}

/** What the poll route stores after the owner approved. */
export async function approveSignIn(
  connections: BmwConnectionRepository,
  attemptId: string,
  input: SignIn
): Promise<boolean> {
  const encrypt = input.encrypt ?? placeholder;
  const poll = await connections.claimAuthorizationPoll(input.ownerId, attemptId, new Date());
  if (poll.kind !== "claimed") throw new Error(`The synthetic poll was ${poll.kind}.`);
  return connections.completeAuthorization({
    ownerId: input.ownerId,
    attemptId,
    claimToken: poll.claimToken,
    connectionId: input.connectionId,
    encryptedClientId: encrypt("client_id"),
    encryptedStreamingUsername: encrypt("streaming_username"),
    personalOwnerHash: input.personalOwnerHash,
    externalAccountHash: input.externalAccountHash ?? `synthetic-account-${input.connectionId}`,
    encryptedAccessToken: encrypt("access_token"),
    encryptedIdToken: encrypt("id_token"),
    encryptedRefreshToken: encrypt("refresh_token"),
    accessTokenExpiresAt: new Date(Date.now() + 60 * 60_000),
    idTokenExpiresAt: new Date(Date.now() + 60 * 60_000),
    refreshTokenExpiresAt: new Date(Date.now() + 14 * 24 * 60 * 60_000)
  });
}

/** Both steps: the connection is at `mapping_required` afterwards. */
export async function signIn(connections: BmwConnectionRepository, input: SignIn) {
  const attemptId = await startSignIn(connections, input);
  if (!(await approveSignIn(connections, attemptId, input)))
    throw new Error("The synthetic sign-in was not completed.");
  return attemptId;
}

/** What the link route stores for the chosen car. */
export async function linkVehicle(
  connections: BmwConnectionRepository,
  input: {
    ownerId: string;
    vehicleId: string;
    connectionId: string;
    attemptId: string;
    vin: string;
    containerId?: string;
  }
): Promise<boolean> {
  const { ownerId, vehicleId, connectionId, attemptId, vin } = input;
  const claim = await connections.claimAuthorizationLink({
    ownerId,
    attemptId,
    vehicleId,
    externalVin: vin
  });
  if (!claim) return false;
  return connections.linkVerifiedVehicle({
    ownerId,
    attemptId,
    claimToken: claim.claimToken,
    connectionId,
    vehicleId,
    externalVin: vin,
    containerId: input.containerId ?? "synthetic-container"
  });
}
