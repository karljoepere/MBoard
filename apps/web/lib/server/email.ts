import "server-only";

import { DevelopmentEmailRepository } from "@mboard/db";
import type { ReminderDigest } from "@mboard/domain";
import {
  buildReminderEmail,
  createEmailDelivery,
  type OutgoingEmail
} from "@mboard/integrations/email";

import { buildActionEmail, type ActionEmailPurpose } from "../email-templates";
import { database } from "./database";
import { getServerEnvironment } from "./env";

const repository = new DevelopmentEmailRepository(database.db);

/**
 * Development and tests capture the message locally; external mode (always in production) sends
 * it through Resend (M12a) with the adapter the worker also uses (M12d). A failed delivery
 * throws, so the request fails closed.
 */
function deliver(message: OutgoingEmail): Promise<void> {
  return createEmailDelivery({
    settings: getServerEnvironment(),
    capture: (email) => repository.capture(email)
  })(message);
}

/** Email verification and password reset. */
export async function deliverActionEmail(input: {
  recipient: string;
  purpose: ActionEmailPurpose;
  actionUrl: string;
}): Promise<void> {
  await deliver({
    to: input.recipient,
    purpose: input.purpose,
    actionUrl: input.actionUrl,
    email: buildActionEmail(input.purpose, input.actionUrl)
  });
}

/** Settings › Account › "Send me a preview" (M12d): only ever the signed-in user's own address. */
export async function deliverReminderPreview(
  recipient: string,
  digest: ReminderDigest
): Promise<void> {
  const { APP_BASE_URL } = getServerEnvironment();
  await deliver({
    to: recipient,
    purpose: "reminder-preview",
    actionUrl: new URL("/settings/account", APP_BASE_URL).href,
    email: buildReminderEmail(digest, APP_BASE_URL)
  });
}

export async function listCapturedEmails(recipient?: string) {
  const environment = getServerEnvironment();
  if (environment.APP_ENV === "production" || environment.EMAIL_DELIVERY_MODE !== "capture") {
    throw new Error("Local email capture is unavailable.");
  }
  return repository.list(recipient);
}
