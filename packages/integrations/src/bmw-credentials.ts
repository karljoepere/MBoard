import { createHash } from "node:crypto";

import { BmwProviderError, type BmwTokens } from "./bmw-provider";
import {
  constantTimeEqual,
  decryptCredential,
  encryptCredential,
  type CredentialKeyring
} from "./credential-crypto";

/**
 * A connection's stored tokens (M12f): one place that decides whether they are still good, renews
 * them and encrypts the new ones, for the worker and for the web's vehicle choice after a sign-in.
 */

export type StoredBmwCredentials = {
  stateVersion: number;
  tokenVersion: number;
  externalAccountHash: string | null;
  encryptedStreamingUsername: string | null;
  encryptedAccessToken: string | null;
  encryptedIdToken: string | null;
  encryptedRefreshToken: string | null;
  accessTokenExpiresAt: Date | null;
  idTokenExpiresAt: Date | null;
  refreshTokenExpiresAt: Date | null;
};

type CredentialOwner = { ownerId: string; connectionId: string };

/** Decrypted tokens and the versions they were stored with. */
export type BmwSessionTokens = {
  accessToken: string;
  idToken: string;
  accessTokenExpiresAt: Date;
  idTokenExpiresAt: Date;
  authStateVersion: number;
  authTokenVersion: number;
};

export type EncryptedBmwTokens = {
  encryptedAccessToken: string;
  encryptedIdToken: string;
  encryptedRefreshToken: string;
  accessTokenExpiresAt: Date;
  idTokenExpiresAt: Date;
  refreshTokenExpiresAt: Date;
};

export function bmwAccountHash(gcid: string): string {
  return createHash("sha256").update(gcid).digest("hex");
}

export function encryptBmwTokens(
  tokens: BmwTokens,
  context: CredentialOwner,
  keyring: CredentialKeyring
): EncryptedBmwTokens {
  return {
    encryptedAccessToken: encryptCredential(
      tokens.accessToken,
      { ...context, kind: "access_token" },
      keyring
    ),
    encryptedIdToken: encryptCredential(tokens.idToken, { ...context, kind: "id_token" }, keyring),
    encryptedRefreshToken: encryptCredential(
      tokens.refreshToken,
      { ...context, kind: "refresh_token" },
      keyring
    ),
    accessTokenExpiresAt: tokens.accessTokenExpiresAt,
    idTokenExpiresAt: tokens.idTokenExpiresAt,
    refreshTokenExpiresAt: tokens.refreshTokenExpiresAt
  };
}

/** The stored access and ID token, or `null` when one is missing. */
export function readStoredTokens(
  stored: StoredBmwCredentials,
  context: CredentialOwner,
  keyring: CredentialKeyring
): BmwSessionTokens | null {
  if (
    !stored.encryptedAccessToken ||
    !stored.encryptedIdToken ||
    !stored.accessTokenExpiresAt ||
    !stored.idTokenExpiresAt
  )
    return null;
  return {
    accessToken: decryptCredential(
      stored.encryptedAccessToken,
      { ...context, kind: "access_token" },
      keyring
    ),
    idToken: decryptCredential(stored.encryptedIdToken, { ...context, kind: "id_token" }, keyring),
    accessTokenExpiresAt: stored.accessTokenExpiresAt,
    idTokenExpiresAt: stored.idTokenExpiresAt,
    authStateVersion: stored.stateVersion,
    authTokenVersion: stored.tokenVersion
  };
}

/** Whether both tokens are good for at least this much longer. */
export function tokensValidFor(
  tokens: Pick<BmwSessionTokens, "accessTokenExpiresAt" | "idTokenExpiresAt">,
  now: Date,
  minimumMs: number
): boolean {
  return (
    Math.min(tokens.accessTokenExpiresAt.getTime(), tokens.idTokenExpiresAt.getTime()) >
    now.getTime() + minimumMs
  );
}

/** What `withSerializedRefresh` stores and hands back. */
export type RefreshedCredentials = {
  value: BmwSessionTokens;
  encryptedAccessToken: string;
  encryptedIdToken: string;
  encryptedRefreshToken?: string;
  accessTokenExpiresAt: Date;
  idTokenExpiresAt: Date;
  refreshTokenExpiresAt?: Date;
  write?: boolean;
};

/** Hands the stored tokens back unchanged. */
export function keepStoredTokens(
  stored: StoredBmwCredentials,
  tokens: BmwSessionTokens
): RefreshedCredentials {
  return {
    value: tokens,
    encryptedAccessToken: stored.encryptedAccessToken!,
    encryptedIdToken: stored.encryptedIdToken!,
    accessTokenExpiresAt: tokens.accessTokenExpiresAt,
    idTokenExpiresAt: tokens.idTokenExpiresAt,
    write: false
  };
}

/** Asks BMW for new tokens, and refuses them when they belong to another BMW account. */
export async function renewStoredTokens(input: {
  stored: StoredBmwCredentials;
  context: CredentialOwner;
  keyring: CredentialKeyring;
  refreshTokens: (
    refreshToken: string,
    now: Date,
    previousRefreshExpiresAt?: Date
  ) => Promise<BmwTokens>;
  now: Date;
  onRequested?: () => void;
}): Promise<RefreshedCredentials> {
  const { stored, context, keyring, now } = input;
  if (!stored.encryptedRefreshToken || !stored.encryptedStreamingUsername)
    throw new Error("refresh_token_unavailable");
  const refreshToken = decryptCredential(
    stored.encryptedRefreshToken,
    { ...context, kind: "refresh_token" },
    keyring
  );
  const expectedIdentity = decryptCredential(
    stored.encryptedStreamingUsername,
    { ...context, kind: "streaming_username" },
    keyring
  );
  input.onRequested?.();
  const tokens = await input.refreshTokens(
    refreshToken,
    now,
    stored.refreshTokenExpiresAt ?? undefined
  );
  if (
    !constantTimeEqual(tokens.gcid, expectedIdentity) ||
    !stored.externalAccountHash ||
    !constantTimeEqual(bmwAccountHash(tokens.gcid), stored.externalAccountHash)
  )
    throw new BmwProviderError("account_mismatch", "BMW account identity changed.");
  const encrypted = encryptBmwTokens(tokens, context, keyring);
  return {
    value: {
      accessToken: tokens.accessToken,
      idToken: tokens.idToken,
      accessTokenExpiresAt: tokens.accessTokenExpiresAt,
      idTokenExpiresAt: tokens.idTokenExpiresAt,
      authStateVersion: stored.stateVersion,
      authTokenVersion: stored.tokenVersion + 1
    },
    encryptedAccessToken: encrypted.encryptedAccessToken,
    encryptedIdToken: encrypted.encryptedIdToken,
    accessTokenExpiresAt: encrypted.accessTokenExpiresAt,
    idTokenExpiresAt: encrypted.idTokenExpiresAt,
    ...(tokens.refreshTokenReplaced
      ? {
          encryptedRefreshToken: encrypted.encryptedRefreshToken,
          refreshTokenExpiresAt: encrypted.refreshTokenExpiresAt
        }
      : {})
  };
}

/** Whether BMW itself refused the credentials, so only a new sign-in helps. */
export function needsNewSignIn(error: unknown): error is BmwProviderError {
  return (
    error instanceof BmwProviderError &&
    (error.code === "invalid_grant" || error.code === "account_mismatch")
  );
}
