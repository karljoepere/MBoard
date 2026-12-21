import { describe, expect, it, vi } from "vitest";

import { buildActionEmail } from "../email-templates";
import { EmailDeliveryError, RESEND_ENDPOINT, sendWithResend } from "./resend";

const secretUrl =
  "https://mboard.example.invalid/reset-password/synthetic-token-123?callbackURL=%2F";
const apiKey = "re_synthetic_api_key_value";

function stub(...answers: Array<number | Error>) {
  const calls: Array<{ url: string; init: RequestInit }> = [];
  const fetcher = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(url), init: init ?? {} });
    const answer = answers.shift();
    if (answer instanceof Error) throw answer;
    return new Response(JSON.stringify({ id: "synthetic-id", message: secretUrl }), {
      status: answer ?? 200
    });
  }) as unknown as typeof fetch;
  return { fetcher, calls };
}

const base = {
  apiKey,
  from: "MBoard <no-reply@mboard.example.invalid>",
  to: "owner@example.invalid",
  email: buildActionEmail("password-reset", secretUrl),
  wait: async () => undefined
};

describe("Resend delivery (M12a)", () => {
  it("posts one JSON message with the key only in the Authorization header", async () => {
    const { fetcher, calls } = stub(200);
    const log = vi.fn();
    await sendWithResend({ ...base, fetcher, log, idempotencyKey: "synthetic-key" });
    expect(calls).toHaveLength(1);
    const [call] = calls;
    expect(call?.url).toBe(RESEND_ENDPOINT);
    expect(call?.init.method).toBe("POST");
    const headers = call?.init.headers as Record<string, string>;
    expect(headers.authorization).toBe(`Bearer ${apiKey}`);
    expect(headers["content-type"]).toBe("application/json");
    expect(headers["idempotency-key"]).toBe("synthetic-key");
    const body = JSON.parse(String(call?.init.body)) as Record<string, unknown>;
    expect(body).toEqual({
      from: base.from,
      to: ["owner@example.invalid"],
      subject: "Reset your MBoard password",
      text: base.email.text,
      html: base.email.html
    });
    expect(String(call?.init.body)).not.toContain(apiKey);
    expect(call?.init.signal).toBeInstanceOf(AbortSignal);
    expect(log).toHaveBeenCalledWith("email_delivered", { status: 200 });
  });

  it("retries once on a 5xx or network error with the same idempotency key", async () => {
    const first = stub(503, 200);
    await sendWithResend({ ...base, fetcher: first.fetcher, log: vi.fn() });
    expect(first.calls).toHaveLength(2);
    const keys = first.calls.map(
      (call) => (call.init.headers as Record<string, string>)["idempotency-key"]
    );
    expect(keys[0]).toBe(keys[1]);
    const network = stub(new TypeError("fetch failed"), 200);
    await sendWithResend({ ...base, fetcher: network.fetcher, log: vi.fn() });
    expect(network.calls).toHaveLength(2);
  });

  it("fails closed after the retry and does not retry a 4xx", async () => {
    const twice = stub(500, 502);
    await expect(sendWithResend({ ...base, fetcher: twice.fetcher, log: vi.fn() })).rejects.toEqual(
      new EmailDeliveryError(502)
    );
    expect(twice.calls).toHaveLength(2);
    const refused = stub(422);
    await expect(
      sendWithResend({ ...base, fetcher: refused.fetcher, log: vi.fn() })
    ).rejects.toBeInstanceOf(EmailDeliveryError);
    expect(refused.calls).toHaveLength(1);
  });

  it("logs the event and status only: no key, recipient, link or token", async () => {
    const log = vi.fn();
    const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const infos = vi.spyOn(console, "info").mockImplementation(() => undefined);
    try {
      const { fetcher } = stub(500, new TypeError(`network ${secretUrl}`));
      await expect(sendWithResend({ ...base, fetcher, log })).rejects.toThrow(
        "email_delivery_failed"
      );
      const { fetcher: okFetcher } = stub(200);
      await sendWithResend({ ...base, fetcher: okFetcher });
      const logged = JSON.stringify([log.mock.calls, errors.mock.calls, infos.mock.calls]);
      for (const secret of [
        apiKey,
        "owner@example.invalid",
        "synthetic-token-123",
        "reset-password"
      ])
        expect(logged).not.toContain(secret);
      expect(log.mock.calls).toEqual([
        ["email_delivery_attempt_failed", { status: 500 }],
        ["email_delivery_attempt_failed", { status: "network" }]
      ]);
    } finally {
      errors.mockRestore();
      infos.mockRestore();
    }
  });
});

describe("account email templates (M12a)", () => {
  it("states the purpose, the link, its expiry and what to do if unexpected", () => {
    const verification = buildActionEmail("email-verification", secretUrl);
    expect(verification.subject).toBe("Confirm your email for MBoard");
    for (const part of [verification.text, verification.html]) expect(part).toContain("1 hour");
    expect(verification.text).toContain("If you didn't ask for this, ignore this email.");
    expect(verification.html).toContain("If you didn&#39;t ask for this, ignore this email.");
    expect(verification.text).toContain(secretUrl);
    expect(buildActionEmail("password-reset", secretUrl).subject).toBe(
      "Reset your MBoard password"
    );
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
