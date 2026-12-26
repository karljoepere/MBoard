import { describe, expect, it, vi } from "vitest";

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

const email = {
  subject: "Reset your MBoard password",
  text: `Choose a new password: ${secretUrl}`,
  html: `<p><a href="${secretUrl}">Choose a new password</a></p>`
};

const base = {
  apiKey,
  from: "MBoard <no-reply@mboard.example.invalid>",
  to: "owner@example.invalid",
  email,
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

  const failureOf = (promise: Promise<void>) =>
    promise.then(
      () => null,
      (error: EmailDeliveryError) => error.failure
    );
  const networkError = (code: string) =>
    new TypeError("fetch failed", { cause: Object.assign(new Error(code), { code }) });

  it("separates a certain refusal from a delivery that may have happened (M12d)", async () => {
    const send = (...answers: Array<number | Error>) =>
      failureOf(sendWithResend({ ...base, fetcher: stub(...answers).fetcher, log: vi.fn() }));
    // Never accepted: a 4xx answer, or no connection was made at all.
    expect(await send(422)).toBe("refused");
    expect(await send(429)).toBe("refused");
    expect(await send(networkError("ENOTFOUND"), networkError("ECONNREFUSED"))).toBe("refused");
    // It may have been accepted, whatever the second attempt says.
    expect(await send(networkError("ECONNRESET"), networkError("ENOTFOUND"))).toBe("uncertain");
    expect(await send(new DOMException("timed out", "TimeoutError"), 422)).toBe("uncertain");
    expect(await send(500, 502)).toBe("uncertain");
  });

  it("treats an address list that never connected as refused", async () => {
    const refused = (code: string) => Object.assign(new Error(code), { code });
    const cause = new AggregateError([refused("ECONNREFUSED"), refused("ENETUNREACH")]);
    const { fetcher } = stub(
      new TypeError("fetch failed", { cause }),
      new TypeError("fetch failed", { cause })
    );
    expect(await failureOf(sendWithResend({ ...base, fetcher, log: vi.fn() }))).toBe("refused");
  });

  it("counts a used key with another body as delivered only when repeating an attempt", async () => {
    const answer = (name: string) =>
      vi.fn(
        async () => new Response(JSON.stringify({ name, message: secretUrl }), { status: 409 })
      ) as unknown as typeof fetch;
    const log = vi.fn();
    const repeat = { ...base, log, idempotencyKey: "synthetic-key", repeatsEarlierAttempt: true };
    await sendWithResend({ ...repeat, fetcher: answer("invalid_idempotent_request") });
    expect(log.mock.calls).toEqual([["email_delivered", { status: 409 }]]);
    expect(
      await failureOf(
        sendWithResend({ ...repeat, fetcher: answer("concurrent_idempotent_requests") })
      )
    ).toBe("uncertain");
    expect(
      await failureOf(
        sendWithResend({ ...base, log, fetcher: answer("invalid_idempotent_request") })
      )
    ).toBe("refused");
  });
});
