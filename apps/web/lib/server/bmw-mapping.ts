import "server-only";

import {
  BmwProviderError,
  keepStoredTokens,
  needsNewSignIn,
  readStoredTokens,
  renewStoredTokens,
  tokensValidFor,
  type StoredBmwCredentials
} from "@mboard/integrations";

import { personalBmwConfiguration } from "./bmw-personal";
import { bmwConnectionRepository } from "./services";

/**
 * After a BMW sign-in (M12f): the tokens are stored first, and everything that asks BMW about the
 * account's cars works with the stored ones. So a failure here never costs the sign-in, and the
 * step can be repeated from Settings, also after the access token's hour is over.
 */

/** A token that ends sooner than this is renewed before it is used. */
const MINIMUM_VALIDITY_MS = 60_000;

/** The configured provider, counting each REST request against BMW's daily limit. */
export function budgetedBmwConfiguration(
  ownerId: string,
  connectionId: string,
  around: (reserve: () => Promise<void>) => Promise<void> = (reserve) => reserve()
) {
  return personalBmwConfiguration(() =>
    around(async () => {
      const reservation = await bmwConnectionRepository.reserveRestRequest(ownerId, connectionId);
      if (!reservation.allowed)
        throw new BmwProviderError(
          "local_quota_exhausted",
          "BMW request budget is exhausted until the next UTC reset.",
          Math.ceil((reservation.resetAt.getTime() - Date.now()) / 1_000)
        );
    })
  );
}

export async function mappingAccessToken(input: {
  ownerId: string;
  connection: StoredBmwCredentials & { id: string };
  configuration: ReturnType<typeof personalBmwConfiguration>;
}): Promise<string> {
  const { ownerId, connection, configuration } = input;
  const context = { ownerId, connectionId: connection.id };
  const { keyring, provider } = configuration;
  const stored = readStoredTokens(connection, context, keyring);
  if (stored && tokensValidFor(stored, new Date(), MINIMUM_VALIDITY_MS)) return stored.accessToken;
  const mappingFence = { stateVersion: connection.stateVersion };
  let version = connection.tokenVersion;
  try {
    const renewed = await bmwConnectionRepository.withSerializedRefresh({
      ...context,
      now: new Date(),
      mappingFence,
      refresh: async (current) => {
        version = current.tokenVersion;
        // Another request may have renewed them while this one waited.
        const latest = readStoredTokens(current, context, keyring);
        return latest && tokensValidFor(latest, new Date(), MINIMUM_VALIDITY_MS)
          ? keepStoredTokens(current, latest)
          : renewStoredTokens({
              stored: current,
              context,
              keyring,
              refreshTokens: (...request) => provider.refreshTokens(...request),
              now: new Date()
            });
      }
    });
    return renewed.accessToken;
  } catch (error) {
    if (needsNewSignIn(error))
      await bmwConnectionRepository.requireReauthorization({
        ...context,
        errorCode: error.code,
        expectedStateVersion: connection.stateVersion,
        expectedTokenVersion: version,
        mappingFence
      });
    throw error;
  }
}
