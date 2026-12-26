import type { EmailContent } from "./layout";
import { sendWithResend, type DeliveryLog } from "./resend";

/**
 * How this process delivers email, decided once from its environment (M12a, shared since M12d).
 * Development and tests capture messages in the database; production always sends through Resend.
 */
export type EmailSettings = {
  APP_ENV: "development" | "test" | "production";
  APP_BASE_URL: string;
  EMAIL_DELIVERY_MODE: "capture" | "external";
  EMAIL_FROM: string;
  EMAIL_PROVIDER_API_KEY?: string | undefined;
};

/** `Name <address>` or a bare address, as Resend accepts it. */
const SENDER_PATTERN =
  /^(?:[^<>\r\n]{1,64} <[^\s<>@]+@[^\s<>@]+\.[^\s<>@]+>|[^\s<>@]+@[^\s<>@]+\.[^\s<>@]+)$/;

export function isLoopbackUrl(value: string): boolean {
  const hostname = new URL(value).hostname;
  return hostname === "127.0.0.1" || hostname === "localhost" || hostname === "::1";
}

export type EmailSettingsIssue = { path: keyof EmailSettings; message: string };

/** The fail-closed rules both processes apply at startup; an empty list means valid. */
export function emailSettingsIssues(value: EmailSettings): EmailSettingsIssue[] {
  const issues: EmailSettingsIssue[] = [];
  if (value.EMAIL_DELIVERY_MODE === "capture" && !isLoopbackUrl(value.APP_BASE_URL))
    issues.push({
      path: "APP_BASE_URL",
      message: "Captured authentication links require a loopback-only URL."
    });
  if (value.APP_ENV !== "production") return issues;
  if (value.EMAIL_DELIVERY_MODE !== "external")
    issues.push({
      path: "EMAIL_DELIVERY_MODE",
      message: "Production cannot use local email capture."
    });
  if (!value.EMAIL_PROVIDER_API_KEY)
    issues.push({
      path: "EMAIL_PROVIDER_API_KEY",
      message: "Production requires an external email provider credential."
    });
  if (!value.APP_BASE_URL.startsWith("https://"))
    issues.push({ path: "APP_BASE_URL", message: "Production APP_BASE_URL must use HTTPS." });
  if (!SENDER_PATTERN.test(value.EMAIL_FROM))
    issues.push({
      path: "EMAIL_FROM",
      message: 'Production EMAIL_FROM must be "Name <address>" or an address.'
    });
  return issues;
}

export type CapturedEmail = {
  recipient: string;
  purpose: string;
  subject: string;
  actionUrl: string;
  bodyText: string;
};

export type OutgoingEmail = {
  to: string;
  /** What the message is for, for example "email-verification"; stored only when captured. */
  purpose: string;
  /** The message's main link; stored only when captured. */
  actionUrl: string;
  email: EmailContent;
  idempotencyKey?: string;
  repeatsEarlierAttempt?: boolean;
};

export type DeliverEmail = (message: OutgoingEmail) => Promise<void>;

/**
 * The one way MBoard sends an email. A failed external delivery throws `EmailDeliveryError`; a
 * missing configuration fails closed.
 */
export function createEmailDelivery(input: {
  settings: EmailSettings;
  capture: (email: CapturedEmail) => Promise<void>;
  log?: DeliveryLog;
  fetcher?: typeof fetch;
}): DeliverEmail {
  const { settings } = input;
  return async (message) => {
    if (settings.EMAIL_DELIVERY_MODE === "capture" && settings.APP_ENV !== "production") {
      await input.capture({
        recipient: message.to,
        purpose: message.purpose,
        subject: message.email.subject,
        actionUrl: message.actionUrl,
        bodyText: message.email.text
      });
      return;
    }
    if (settings.EMAIL_DELIVERY_MODE !== "external" || !settings.EMAIL_PROVIDER_API_KEY)
      throw new Error("External email delivery is not configured; delivery failed closed.");
    await sendWithResend({
      apiKey: settings.EMAIL_PROVIDER_API_KEY,
      from: settings.EMAIL_FROM,
      to: message.to,
      email: message.email,
      ...(input.log ? { log: input.log } : {}),
      ...(input.fetcher ? { fetcher: input.fetcher } : {}),
      ...(message.idempotencyKey ? { idempotencyKey: message.idempotencyKey } : {}),
      ...(message.repeatsEarlierAttempt ? { repeatsEarlierAttempt: true } : {})
    });
  };
}
