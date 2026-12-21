import { randomUUID } from "node:crypto";

import type { ActionEmail } from "../email-templates";

/**
 * Milestone 12a: external delivery through Resend's HTTP API with plain `fetch` (no SDK). One
 * retry on a network error or a 5xx answer, with the same idempotency key so Resend sends the
 * message at most once. The log holds the event name and the status code only — never the API
 * key, the recipient, the subject's link or the token.
 */

export const RESEND_ENDPOINT = "https://api.resend.com/emails";
const ATTEMPT_TIMEOUT_MS = 8_000;
const RETRY_DELAY_MS = 500;

export type DeliveryLog = (event: string, details: { status: number | "network" }) => void;

export class EmailDeliveryError extends Error {
  constructor(readonly status: number | "network") {
    super("email_delivery_failed");
    this.name = "EmailDeliveryError";
  }
}

export async function sendWithResend(input: {
  apiKey: string;
  from: string;
  to: string;
  email: ActionEmail;
  fetcher?: typeof fetch;
  log?: DeliveryLog;
  idempotencyKey?: string;
  wait?: (ms: number) => Promise<void>;
}): Promise<void> {
  const fetcher = input.fetcher ?? fetch;
  const log = input.log ?? defaultLog;
  const wait = input.wait ?? ((ms: number) => new Promise((resolve) => setTimeout(resolve, ms)));
  const idempotencyKey = input.idempotencyKey ?? randomUUID();
  const body = JSON.stringify({
    from: input.from,
    to: [input.to],
    subject: input.email.subject,
    text: input.email.text,
    html: input.email.html
  });
  let lastStatus: number | "network" = "network";
  for (let attempt = 1; attempt <= 2; attempt += 1) {
    let status: number | "network";
    try {
      const response = await fetcher(RESEND_ENDPOINT, {
        method: "POST",
        headers: {
          authorization: `Bearer ${input.apiKey}`,
          "content-type": "application/json",
          "idempotency-key": idempotencyKey,
          "user-agent": "MBoard"
        },
        body,
        cache: "no-store",
        redirect: "error",
        signal: AbortSignal.timeout(ATTEMPT_TIMEOUT_MS)
      });
      status = response.status;
      // The answer's body (a message id or an error text) is never read into logs.
      await response.body?.cancel().catch(() => undefined);
      if (response.ok) {
        log("email_delivered", { status });
        return;
      }
    } catch {
      status = "network";
    }
    lastStatus = status;
    const retryable = status === "network" || status >= 500;
    log("email_delivery_attempt_failed", { status });
    if (!retryable || attempt === 2) break;
    await wait(RETRY_DELAY_MS);
  }
  throw new EmailDeliveryError(lastStatus);
}

function defaultLog(event: string, details: { status: number | "network" }): void {
  const line = JSON.stringify({ event, status: details.status });
  if (event === "email_delivered") console.info(line);
  else console.error(line);
}
