/**
 * Milestone 12a: the two account emails MBoard sends (pure). Plain text plus a simple HTML part
 * in MBoard's tone: the action link, how long it works, and what to do if the email was not
 * expected. No tracking pixel, no remote image, no third-party resource.
 */

export type ActionEmailPurpose = "email-verification" | "password-reset";

export type ActionEmail = { subject: string; text: string; html: string };

/** Both links last one hour (Better Auth's verification `expiresIn` and its reset default). */
export const ACTION_LINK_LIFETIME_TEXT = "1 hour";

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

function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

export function buildActionEmail(purpose: ActionEmailPurpose, actionUrl: string): ActionEmail {
  const url = new URL(actionUrl);
  if (url.protocol !== "https:" && url.protocol !== "http:") throw new Error("invalid_action_url");
  const copy = COPY[purpose];
  const ignore =
    "If you didn't ask for this, ignore this email. Nothing changes until the link is used.";
  const expiry = `The link works for ${ACTION_LINK_LIFETIME_TEXT}.`;
  const text = [copy.lead, "", url.href, "", expiry, ignore, "", "MBoard"].join("\n");
  const href = escapeHtml(url.href);
  const html = `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>${escapeHtml(copy.subject)}</title></head>
<body style="margin:0;padding:24px;background:#0d0f13;color:#e7e9ee;font-family:system-ui,-apple-system,'Segoe UI',sans-serif;font-size:16px;line-height:1.5">
<div style="max-width:480px;margin:0 auto">
<p style="margin:0 0 16px;font-weight:600;font-size:18px">MBoard</p>
<p style="margin:0 0 20px">${escapeHtml(copy.lead)}</p>
<p style="margin:0 0 20px"><a href="${href}" style="display:inline-block;padding:10px 16px;border-radius:8px;background:#e7e9ee;color:#0d0f13;text-decoration:none;font-weight:600">${escapeHtml(copy.button)}</a></p>
<p style="margin:0 0 20px;font-size:14px;color:#a3a9b6;word-break:break-all">Or open this link: <a href="${href}" style="color:#a3a9b6">${href}</a></p>
<p style="margin:0 0 8px;font-size:14px;color:#a3a9b6">${escapeHtml(expiry)}</p>
<p style="margin:0;font-size:14px;color:#a3a9b6">${escapeHtml(ignore)}</p>
</div>
</body>
</html>`;
  return { subject: copy.subject, text, html };
}
