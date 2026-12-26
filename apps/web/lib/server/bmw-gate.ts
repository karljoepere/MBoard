import "server-only";

import type { ApplicationPrincipal } from "@mboard/domain";
import { constantTimeEqual } from "@mboard/integrations";

import { getServerEnvironment, type ServerEnvironment } from "./env";

export function personalBmwAccessAllowedForEnvironment(
  principal: ApplicationPrincipal,
  environment: Pick<ServerEnvironment, "BMW_PERSONAL_ENABLED" | "BMW_ALLOWED_OWNER_EMAIL">
): boolean {
  return Boolean(
    environment.BMW_PERSONAL_ENABLED &&
    environment.BMW_ALLOWED_OWNER_EMAIL &&
    constantTimeEqual(principal.email.toLowerCase(), environment.BMW_ALLOWED_OWNER_EMAIL)
  );
}

export function personalBmwAccessAllowed(principal: ApplicationPrincipal): boolean {
  return personalBmwAccessAllowedForEnvironment(principal, getServerEnvironment());
}

/**
 * The synthetic mock connection (M12c, owner's site sweep): available in development and test,
 * where tests and CI depend on it, and not offered in production, where synthetic data must never
 * sit beside the owner's real car. An existing mock connection is still listed in production so
 * it can be disconnected.
 */
export function mockBmwConnectionAllowedForEnvironment(
  environment: Pick<ServerEnvironment, "APP_ENV">
): boolean {
  return environment.APP_ENV !== "production";
}

export function mockBmwConnectionAllowed(): boolean {
  return mockBmwConnectionAllowedForEnvironment(getServerEnvironment());
}
