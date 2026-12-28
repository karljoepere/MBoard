import { describe, expect, it } from "vitest";

import { buildActionEmail } from "./email-templates";

const secretUrl =
  "https://mboard.example.invalid/reset-password/synthetic-token-123?callbackURL=%2F";

describe("account email templates (M12a)", () => {
  it("states the purpose, the link, its expiry and what to do if unexpected", () => {
    const verification = buildActionEmail("email-verification", secretUrl);
    expect(verification.subject).toBe("Confirm your email for MBoard");
    for (const part of [verification.text, verification.html])
      expect(part).toContain("The link works for 24 hours.");
    expect(verification.text).toContain("If you didn't ask for this, ignore this email.");
    expect(verification.html).toContain("If you didn&#39;t ask for this, ignore this email.");
    expect(verification.text).toContain(secretUrl);
    const reset = buildActionEmail("password-reset", secretUrl);
    expect(reset.subject).toBe("Reset your MBoard password");
    for (const part of [reset.text, reset.html])
      expect(part).toContain("The link works for 1 hour.");
  });

  it("escapes the link in HTML and loads nothing remote", () => {
    const email = buildActionEmail(
      "password-reset",
      'https://mboard.example.invalid/reset?x="><script>alert(1)</script>'
    );
    expect(email.html).not.toContain("<script>");
    expect(email.html).not.toMatch(/<img|src=|url\(|@import/i);
    const links = [...email.html.matchAll(/href="([^"]+)"/g)].map((match) => match[1]);
    expect(links.length).toBe(2);
    for (const link of links)
      expect(link?.startsWith("https://mboard.example.invalid/")).toBe(true);
  });

  it("refuses a non-web link", () => {
    expect(() => buildActionEmail("password-reset", "javascript:alert(1)")).toThrow();
  });
});
