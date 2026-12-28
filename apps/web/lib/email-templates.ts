/**
 * Milestone 12a: the two account emails MBoard sends (pure). Plain text plus a simple HTML part
 * in MBoard's tone: the action link, how long it works, and what to do if the email was not
 * expected. No tracking pixel, no remote image, no third-party resource.
 */

import { emailPage, escapeHtml, type EmailContent } from "@mboard/integrations/email";

export type ActionEmailPurpose = "email-verification" | "password-reset";

export type ActionEmail = EmailContent;

/** How long each link works, as `lib/auth.ts` configures it. */
export const ACTION_LINK_LIFETIME_TEXT: Record<ActionEmailPurpose, string> = {
  "email-verification": "24 hours",
  "password-reset": "1 hour"
};

const COPY: Record<ActionEmailPurpose, { subject: string; lead: string; button: string }> = {
  "email-verification": {
    subject: "Confirm your email for MBoard",
    lead: "Confirm your email address to finish setting up your MBoard account.",
    button: "Confirm email"
  },
  "password-reset": {
    subject: "Reset your MBoard password",
    lead: "Someone asked to reset the password of your MBoard account. Choose a new password with this link.",
    button: "Choose a new password"
  }
};

export function actionEmailSubject(purpose: ActionEmailPurpose): string {
  return COPY[purpose].subject;
}

export function buildActionEmail(purpose: ActionEmailPurpose, actionUrl: string): ActionEmail {
  const url = new URL(actionUrl);
  if (url.protocol !== "https:" && url.protocol !== "http:") throw new Error("invalid_action_url");
  const copy = COPY[purpose];
  const ignore =
    "If you didn't ask for this, ignore this email. Nothing changes until the link is used.";
  const expiry = `The link works for ${ACTION_LINK_LIFETIME_TEXT[purpose]}.`;
  const text = [copy.lead, "", url.href, "", expiry, ignore, "", "MBoard"].join("\n");
  const href = escapeHtml(url.href);
  const html = emailPage(copy.subject, [
    `<p style="margin:0 0 20px">${escapeHtml(copy.lead)}</p>`,
    `<p style="margin:0 0 20px"><a href="${href}" style="display:inline-block;padding:10px 16px;border-radius:8px;background:#e7e9ee;color:#0d0f13;text-decoration:none;font-weight:600">${escapeHtml(copy.button)}</a></p>`,
    `<p style="margin:0 0 20px;font-size:14px;color:#a3a9b6;word-break:break-all">Or open this link: <a href="${href}" style="color:#a3a9b6">${href}</a></p>`,
    `<p style="margin:0 0 8px;font-size:14px;color:#a3a9b6">${escapeHtml(expiry)}</p>`,
    `<p style="margin:0;font-size:14px;color:#a3a9b6">${escapeHtml(ignore)}</p>`
  ]);
  return { subject: copy.subject, text, html };
}
