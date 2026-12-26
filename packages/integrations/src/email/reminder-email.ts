import type { ReminderDigest } from "@mboard/domain";

import { emailPage, escapeHtml, type EmailContent } from "./layout";

/**
 * The daily reminder email (M12d): plain text and simple HTML from the same digest. Links are app
 * pages that need a sign-in; no link carries a token.
 */
export function buildReminderEmail(digest: ReminderDigest, appBaseUrl: string): EmailContent {
  const link = (path: string) => new URL(path, appBaseUrl).href;
  const settingsUrl = link("/settings/account");
  const footer = "You get this because email reminders are on.";
  const nothing = "Nothing to remind you about today.";
  const once = "Each reminder is sent once. Work that is still due stays listed in MBoard.";

  const text: string[] = [];
  const html: string[] = [];
  const muted = "font-size:14px;color:#a3a9b6";
  if (digest.vehicles.length === 0) {
    text.push(nothing, once, "");
    html.push(
      `<p style="margin:0 0 8px">${nothing}</p>`,
      `<p style="margin:0 0 20px;${muted}">${once}</p>`
    );
  }
  for (const vehicle of digest.vehicles) {
    text.push(vehicle.model, "");
    html.push(
      `<h1 style="margin:20px 0 8px;font-size:18px;font-weight:600">${escapeHtml(vehicle.model)}</h1>`
    );
    for (const group of vehicle.groups) {
      text.push(group.heading);
      html.push(`<p style="margin:12px 0 4px;${muted}">${escapeHtml(group.heading)}</p>`);
      for (const line of group.lines) {
        text.push(`- ${line.text}`, `  ${link(line.path)}`);
        html.push(
          `<p style="margin:0 0 8px"><a href="${escapeHtml(link(line.path))}" style="color:#e7e9ee">${escapeHtml(line.text)}</a></p>`
        );
      }
      text.push("");
    }
  }
  text.push(footer, `Change them in Settings › Account: ${settingsUrl}`, "", "MBoard");
  html.push(
    `<p style="margin:24px 0 0;${muted}">${footer} Change them in <a href="${escapeHtml(settingsUrl)}" style="color:#a3a9b6">Settings › Account</a>.</p>`
  );
  return {
    subject: digest.subject,
    text: text.join("\n"),
    html: emailPage(digest.subject, html)
  };
}
