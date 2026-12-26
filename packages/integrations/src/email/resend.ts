import { randomUUID } from "node:crypto";

import type { EmailContent } from "./layout";

/**
 * External delivery through Resend's HTTP API with plain `fetch` (no SDK), shared by the web
 * (account emails, M12a) and the worker (reminders, M12d). One retry on a network error or a 5xx
 * answer, with the same idempotency key so Resend sends the message at most once. The log holds
 * the event name and the status code only — never the API key, the recipient, the subject, a link
 * or a token.
 */

export const RESEND_ENDPOINT = "https://api.resend.com/emails";
const ATTEMPT_TIMEOUT_MS = 8_000;
const RETRY_DELAY_MS = 500;

export type DeliveryLog = (event: string, details: { status: number | "network" }) => void;

/**
 * `refused`: the message was certainly not accepted (a 4xx answer, or no connection was made).
 * `uncertain`: it may have been accepted (a timeout, a broken connection or a 5xx answer).
 */
export type DeliveryFailure = "refused" | "uncertain";

export class EmailDeliveryError extends Error {
  constructor(
    readonly status: number | "network",
    readonly failure: DeliveryFailure = "uncertain"
  ) {
    super("email_delivery_failed");
    this.name = "EmailDeliveryError";
  }
}

/** Errors raised before any byte reached Resend, so the message can't have been accepted. */
const NOT_CONNECTED = new Set([
  "ENOTFOUND",
  "EAI_AGAIN",
  "ECONNREFUSED",
  "ENETUNREACH",
  "EHOSTUNREACH",
  "UND_ERR_CONNECT_TIMEOUT"
]);

function neverConnected(error: unknown): boolean {
  const cause = error instanceof Error ? error.cause : undefined;
  // Node tries every address of a host and reports the attempts together.
  if (cause instanceof AggregateError)
    return cause.errors.length > 0 && cause.errors.every((entry) => hasNotConnectedCode(entry));
  return hasNotConnectedCode(cause);
}

function hasNotConnectedCode(value: unknown): boolean {
  return (
    typeof value === "object" &&
    value !== null &&
    "code" in value &&
    typeof value.code === "string" &&
    NOT_CONNECTED.has(value.code)
  );
}

export async function sendWithResend(input: {
  apiKey: string;
  from: string;
  to: string;
  email: EmailContent;
  fetcher?: typeof fetch;
  log?: DeliveryLog;
  idempotencyKey?: string;
  /**
   * The key belongs to an earlier attempt whose outcome is unknown. Resend answers `409
   * invalid_idempotent_request` when that attempt was accepted with a different body, which then
   * counts as delivered: the reader already has the earlier version.
   */
  repeatsEarlierAttempt?: boolean;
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
  // Once one attempt may have been accepted, a later refusal can't make the outcome certain.
  let failure: DeliveryFailure = input.repeatsEarlierAttempt ? "uncertain" : "refused";
  for (let attempt = 1; attempt <= 2; attempt += 1) {
    let status: number | "network";
    let certainlyRefused: boolean;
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
      const acceptedEarlier =
        status === 409 && input.repeatsEarlierAttempt === true
          ? await answersAlreadyUsedKey(response)
          : false;
      // The answer's body (a message id or an error text) is never read into logs.
      await response.body?.cancel().catch(() => undefined);
      if (response.ok || acceptedEarlier) {
        log("email_delivered", { status });
        return;
      }
      certainlyRefused = status < 500;
    } catch (error) {
      status = "network";
      certainlyRefused = neverConnected(error);
    }
    lastStatus = status;
    if (!certainlyRefused) failure = "uncertain";
    const retryable = status === "network" || status >= 500;
    log("email_delivery_attempt_failed", { status });
    if (!retryable || attempt === 2) break;
    await wait(RETRY_DELAY_MS);
  }
  throw new EmailDeliveryError(lastStatus, failure);
}

async function answersAlreadyUsedKey(response: Response): Promise<boolean> {
  try {
    const answer = (await response.json()) as { name?: unknown } | null;
    return answer?.name === "invalid_idempotent_request";
  } catch {
    return false;
  }
}

function defaultLog(event: string, details: { status: number | "network" }): void {
  const line = JSON.stringify({ event, status: details.status });
  if (event === "email_delivered") console.info(line);
  else console.error(line);
}
