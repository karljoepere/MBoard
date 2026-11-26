import "server-only";

import { DevelopmentEmailRepository } from "@mboard/db";

import { database } from "./database";
import { getServerEnvironment } from "./env";

const repository = new DevelopmentEmailRepository(database.db);

export async function deliverActionEmail(input: {
  recipient: string;
  purpose: "email-verification" | "password-reset";
  subject: string;
  actionUrl: string;
}): Promise<void> {
  const environment = getServerEnvironment();
  if (environment.EMAIL_DELIVERY_MODE === "capture" && environment.APP_ENV !== "production") {
    await repository.capture(input);
    return;
  }
  throw new Error(
    "External email delivery is not configured in Milestone 2; delivery failed closed."
  );
}

export async function listCapturedEmails(recipient?: string) {
  const environment = getServerEnvironment();
  if (environment.APP_ENV === "production" || environment.EMAIL_DELIVERY_MODE !== "capture") {
    throw new Error("Local email capture is unavailable.");
  }
  return repository.list(recipient);
}
