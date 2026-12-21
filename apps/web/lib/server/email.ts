import "server-only";

import { DevelopmentEmailRepository } from "@mboard/db";

import { buildActionEmail, type ActionEmailPurpose } from "../email-templates";
import { database } from "./database";
import { getServerEnvironment } from "./env";
import { sendWithResend } from "./resend";

const repository = new DevelopmentEmailRepository(database.db);

/**
 * Email verification and password reset. Development and tests capture the message locally;
 * external mode (always in production) sends it through Resend (M12a). A failed delivery throws,
 * so the request fails closed and the user sees the existing generic error.
 */
export async function deliverActionEmail(input: {
  recipient: string;
  purpose: ActionEmailPurpose;
  actionUrl: string;
}): Promise<void> {
  const environment = getServerEnvironment();
  const email = buildActionEmail(input.purpose, input.actionUrl);
  if (environment.EMAIL_DELIVERY_MODE === "capture" && environment.APP_ENV !== "production") {
    await repository.capture({ ...input, subject: email.subject });
    return;
  }
  if (environment.EMAIL_DELIVERY_MODE !== "external" || !environment.EMAIL_PROVIDER_API_KEY)
    throw new Error("External email delivery is not configured; delivery failed closed.");
  await sendWithResend({
    apiKey: environment.EMAIL_PROVIDER_API_KEY,
    from: environment.EMAIL_FROM,
    to: input.recipient,
    email
  });
}

export async function listCapturedEmails(recipient?: string) {
  const environment = getServerEnvironment();
  if (environment.APP_ENV === "production" || environment.EMAIL_DELIVERY_MODE !== "capture") {
    throw new Error("Local email capture is unavailable.");
  }
  return repository.list(recipient);
}
