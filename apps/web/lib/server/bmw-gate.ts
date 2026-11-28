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
