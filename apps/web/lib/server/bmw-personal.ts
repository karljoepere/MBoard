import "server-only";

import {
  PersonalBmwCarDataProvider,
  parseCredentialKeyring,
  type CredentialKeyring
} from "@mboard/integrations";

import { getServerEnvironment } from "./env";

export function personalBmwConfiguration(beforeRestRequest?: () => Promise<void>): {
  provider: PersonalBmwCarDataProvider;
  keyring: CredentialKeyring;
  clientId: string;
  streamingUsername: string;
} {
  const environment = getServerEnvironment();
  if (
    !environment.BMW_PERSONAL_ENABLED ||
    !environment.BMW_PERSONAL_CLIENT_ID ||
    !environment.BMW_STREAMING_USERNAME ||
    !environment.BMW_ENCRYPTION_KEYS ||
    !environment.BMW_ENCRYPTION_ACTIVE_VERSION
  ) {
    throw new Error("Personal BMW provider is disabled.");
  }
  return {
    provider: new PersonalBmwCarDataProvider(
      environment.BMW_PERSONAL_CLIENT_ID,
      fetch,
      beforeRestRequest
    ),
    keyring: parseCredentialKeyring(
      environment.BMW_ENCRYPTION_KEYS,
      environment.BMW_ENCRYPTION_ACTIVE_VERSION
    ),
    clientId: environment.BMW_PERSONAL_CLIENT_ID,
    streamingUsername: environment.BMW_STREAMING_USERNAME
  };
}
