import { describe, expect, it } from "vitest";

import { buildReminderEmail } from "./reminder-email";

const base = "https://mboard.example.invalid";
const digest = {
  subject: "MBoard: 2 reminders for Synthetic M2",
  vehicles: [
    {
      model: "Synthetic M2",
      groups: [
        {
          heading: "Maintenance",
          lines: [{ text: "Cabin filter · overdue since 23 Sept 2026", path: "/maintenance" }]
        },
        {
          heading: "Issues and tasks",
          lines: [
            {
              text: 'Fix <img src=x onerror="alert(1)"> & more · deadline 3 Jan 2027',
              path: "/maintenance?item=00000000-0000-4000-8000-000000000001"
            }
          ]
        }
      ]
    }
  ]
};

describe("the reminder email (M12d)", () => {
  it("lists every line with its link and says why it was sent", () => {
    const email = buildReminderEmail(digest, base);
    expect(email.subject).toBe("MBoard: 2 reminders for Synthetic M2");
    expect(email.text).toBe(`Synthetic M2

Maintenance
- Cabin filter · overdue since 23 Sept 2026
  ${base}/maintenance

Issues and tasks
- Fix <img src=x onerror="alert(1)"> & more · deadline 3 Jan 2027
  ${base}/maintenance?item=00000000-0000-4000-8000-000000000001

You get this because email reminders are on.
Change them in Settings › Account: ${base}/settings/account

MBoard`);
    expect(email.html).toContain("Settings › Account</a>");
  });

  it("escapes titles and loads nothing remote", () => {
    const { html } = buildReminderEmail(digest, base);
    expect(html).not.toMatch(/<img|<script|src="|url\(|@import/i);
    expect(html).toContain("Fix &lt;img src=x onerror=&quot;alert(1)&quot;&gt; &amp; more");
    const links = [...html.matchAll(/href="([^"]+)"/g)].map((match) => match[1]);
    expect(links).toHaveLength(3);
    for (const link of links) expect(link?.startsWith(`${base}/`)).toBe(true);
  });

  it("has a preview for a day without reminders", () => {
    const email = buildReminderEmail(
      { subject: "MBoard: nothing to remind you about today", vehicles: [] },
      base
    );
    expect(email.text).toContain("Nothing to remind you about today.");
    expect(email.html).toContain("Nothing to remind you about today.");
  });
});
