import { randomBytes, randomUUID } from "node:crypto";

import { createDatabase, DevelopmentEmailRepository, InvitationRepository } from "@mboard/db";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type * as EmailModule from "@/lib/server/email";
import { setupKeyOf, totpCode } from "@/test/totp";

/*
 * Milestone 12g (ADR-031) through Better Auth's real handler and MBoard's registration route on
 * the guarded mboard_test: sign-in limits per client and per address, the email limits, equal
 * answers for unknown addresses, verification emails, reset links, the session's longest lifetime,
 * the origin and redirect checks and what a failure leaves in the log. Requests carry a client
 * address the way Caddy sets it. Every account is synthetic.
 */

vi.hoisted(() => {
  // A trusted proxy, as in production, so that each test client has its own address.
  process.env.TRUST_PROXY_HEADERS = "true";
  process.env.TRUSTED_PROXY_CIDRS = "10.240.12.10/32";
  // The real limits, whatever the local test configuration raises.
  process.env.MBOARD_TEST_SIGN_IN_RATE_LIMIT_MAX = "";
});

/** Stands in front of the real delivery (the local mailbox): it can be held or made to fail. */
const mail = vi.hoisted(() => ({
  before: null as null | (() => Promise<void>)
}));
vi.mock("@/lib/server/email", async (original) => {
  const real = await original<typeof EmailModule>();
  return {
    ...real,
    deliverActionEmail: async (input: Parameters<typeof real.deliverActionEmail>[0]) => {
      await mail.before?.();
      return real.deliverActionEmail(input);
    }
  };
});

if (process.env.APP_ENV !== "test") throw new Error("Auth security tests require APP_ENV=test.");
const migrationUrl = process.env.DATABASE_MIGRATION_URL;
if (!migrationUrl || new URL(migrationUrl).pathname !== "/mboard_test")
  throw new Error("Auth security tests require the guarded mboard_test database.");

const { auth } = await import("@/lib/auth");
const { POST: register } = await import("@/app/api/v1/auth/register/route");
const { ACCOUNT_EMAIL_LIMITS } = await import("@/lib/server/account-email");
const { backgroundTasksSettled } = await import("@/lib/server/background-tasks");
const { database } = await import("@/lib/server/database");
const { getServerEnvironment } = await import("@/lib/server/env");
const { SESSION_MAX_DAYS } = await import("@/lib/server/session-lifetime");
const { SIGN_IN_LIMITS } = await import("@/lib/server/sign-in-limits");

const environment = getServerEnvironment();
const administrative = createDatabase(migrationUrl);
const emails = new DevelopmentEmailRepository(database.db);
const invitations = new InvitationRepository(database.db);
const PASSWORD = "Synthetic-security-123";
const WRONG = "Synthetic-security-000";
const DAY = 24 * 60 * 60_000;

/** A new client address each time (RFC 5737 and RFC 2544 test networks). */
let lastClient = 0;
const newClient = () => {
  lastClient += 1;
  return `198.18.${Math.floor(lastClient / 250)}.${(lastClient % 250) + 1}`;
};

const rows = async <T extends object>(text: string, values: unknown[] = []) =>
  (await administrative.pool.query<T>(text, values)).rows;

let logged: string[] = [];
beforeEach(async () => {
  mail.before = null;
  logged = [];
  for (const level of ["warn", "error"] as const)
    vi.spyOn(console, level).mockImplementation((...values: unknown[]) => {
      logged.push(values.map((value) => (value instanceof Error ? value.stack : value)).join(" "));
    });
  // The limits for all recipients together are shared by the whole database.
  await rows("delete from endpoint_rate_limits");
});
afterEach(async () => {
  mail.before = null;
  await backgroundTasksSettled();
  vi.useRealTimers();
  vi.restoreAllMocks();
});
afterAll(async () => {
  await rows("delete from endpoint_rate_limits");
  await Promise.all([administrative.pool.end(), database.pool.end()]);
});

type Options = {
  client?: string | undefined;
  cookie?: string;
  origin?: string | null;
  body?: unknown;
};
function call(path: string, { client = newClient(), cookie, origin, body }: Options = {}) {
  const headers = new Headers({ "x-forwarded-for": client });
  if (body !== undefined) headers.set("content-type", "application/json");
  if (origin !== null && (origin || body !== undefined))
    headers.set("origin", origin ?? environment.APP_BASE_URL);
  if (cookie) headers.set("cookie", cookie);
  return auth.handler(
    new Request(`${environment.APP_BASE_URL}/api/auth${path}`, {
      method: body === undefined ? "GET" : "POST",
      headers,
      ...(body === undefined ? {} : { body: JSON.stringify(body) })
    })
  );
}
const signIn = (email: string, password: string, client?: string) =>
  call("/sign-in/email", { body: { email, password, rememberMe: true }, client });
const askForReset = (email: string, client?: string) =>
  call("/request-password-reset", { body: { email, redirectTo: "/reset-password" }, client });
const askForVerification = (email: string, client?: string) =>
  call("/send-verification-email", {
    body: { email, callbackURL: "/login?verified=1" },
    client
  });

async function account(
  state: { verified?: boolean; admitted?: boolean } = {}
): Promise<{ id: string; email: string }> {
  const email = `security-${randomUUID()}@example.invalid`;
  const { user } = await auth.api.signUpEmail({
    body: { email, name: "Synthetic Security Owner", password: PASSWORD },
    headers: new Headers({ "x-mboard-internal-auth": environment.MBOARD_INTERNAL_AUTH_SECRET })
  });
  await rows(
    "update users set email_verified = $2, application_access_enabled = $3 where id = $1",
    [user.id, state.verified ?? true, state.admitted ?? true]
  );
  return { id: user.id, email };
}

const mailbox = async (email: string, purpose: "password-reset" | "email-verification") => {
  await backgroundTasksSettled();
  return (await emails.list(email)).filter((message) => message.purpose === purpose);
};
const cookieOf = (response: Response) =>
  response.headers
    .getSetCookie()
    .map((line) => line.split(";")[0])
    .join("; ");
/** The token in a captured reset email. */
const resetToken = (url: string) => new URL(url).pathname.split("/").at(-1) ?? "";

describe("sign-in limits", () => {
  it("counts per address and client: another client still gets in with the right password", async () => {
    const { email } = await account();
    const attacker = newClient();
    for (let attempt = 0; attempt < SIGN_IN_LIMITS.perClientPerMinute; attempt += 1)
      expect((await signIn(email, WRONG, attacker)).status).toBe(401);
    // The attacker's sixth attempt isn't even checked, also with the right password.
    expect((await signIn(email, PASSWORD, attacker)).status).toBe(429);
    expect((await signIn(email.toUpperCase(), PASSWORD, attacker)).status).toBe(429);
    // The owner on another address is not affected.
    expect((await signIn(email, PASSWORD, newClient())).status).toBe(200);
  });

  it("stops one client at 20 attempts a quarter of an hour, so it can't lock the address", async () => {
    const { email } = await account();
    const attacker = newClient();
    const start = Date.now();
    vi.useFakeTimers({ now: start, toFake: ["Date"] });
    let checked = 0;
    for (let minute = 0; minute < 12; minute += 1) {
      vi.setSystemTime(start + minute * 66_000);
      for (let attempt = 0; attempt < 3; attempt += 1)
        if ((await signIn(email, WRONG, attacker)).status === 401) checked += 1;
    }
    expect(checked).toBe(SIGN_IN_LIMITS.perClientPerQuarterHour);
    expect((await signIn(email, PASSWORD, newClient())).status).toBe(200);
  }, 60_000);

  it("limits one address over all clients", async () => {
    const { email } = await account();
    // The attempts that came before are written as rows, so the test needs no 50 password hashes.
    for (let attempt = 0; attempt < 2; attempt += 1)
      expect((await signIn(email, WRONG)).status).toBe(401);
    await rows(
      "update endpoint_rate_limits set attempts = $1 where bucket = 'sign-in-email' and attempts = 2",
      [SIGN_IN_LIMITS.perEmailPerQuarterHour - 1]
    );
    expect((await signIn(email, WRONG)).status).toBe(401);
    expect((await signIn(email, PASSWORD)).status).toBe(429);
    // Another address is not affected.
    const other = await account();
    expect((await signIn(other.email, PASSWORD)).status).toBe(200);
  });
});

describe("limits of the account emails", () => {
  it("sends three reset emails an hour to one address and answers the same afterwards", async () => {
    const { email } = await account();
    const answers: string[] = [];
    for (let request = 0; request < ACCOUNT_EMAIL_LIMITS.perRecipientPerHour + 2; request += 1) {
      const response = await askForReset(email);
      answers.push(`${response.status} ${await response.text()}`);
    }
    const unknown = await askForReset(`nobody-${randomUUID()}@example.invalid`);
    answers.push(`${unknown.status} ${await unknown.text()}`);
    expect(new Set(answers).size).toBe(1);
    expect(answers[0]).toMatch(/^200 /);
    expect(await mailbox(email, "password-reset")).toHaveLength(
      ACCOUNT_EMAIL_LIMITS.perRecipientPerHour
    );
    expect(logged.join("\n")).toContain("email.password_reset_limited");
    expect(logged.join("\n")).not.toContain(email);
  });

  it("sends 30 reset emails a day in total, with the same answer when they are used up", async () => {
    const first = await account();
    const second = await account();
    expect((await askForReset(first.email)).status).toBe(200);
    expect(await mailbox(first.email, "password-reset")).toHaveLength(1);
    await rows(
      "update endpoint_rate_limits set attempts = $1 where bucket = 'password-reset-total'",
      [ACCOUNT_EMAIL_LIMITS.passwordResetsPerDay]
    );
    const response = await askForReset(second.email);
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ status: true });
    expect(await mailbox(second.email, "password-reset")).toEqual([]);
    // Verification emails have their own total.
    const unverified = await account({ verified: false });
    expect((await askForVerification(unverified.email)).status).toBe(200);
    expect(await mailbox(unverified.email, "email-verification")).toHaveLength(2);
  });
});

describe("answers that don't reveal an account", () => {
  const median = (values: number[]) =>
    values.sort((a, b) => a - b)[Math.floor(values.length / 2)] ?? Number.NaN;

  it("answers a wrong password, an unknown and a withdrawn address alike, in about the same time", async () => {
    const known = await account();
    const withdrawn = await account({ admitted: false });
    const kinds = {
      known: () => signIn(known.email, WRONG),
      unknown: () => signIn(`nobody-${randomUUID()}@example.invalid`, WRONG),
      withdrawn: () => signIn(withdrawn.email, PASSWORD)
    };
    const times: Record<string, number[]> = { known: [], unknown: [], withdrawn: [] };
    const answers = new Set<string>();
    await kinds.known();
    // Alternating, so that a slow moment of the computer hits every kind.
    for (let round = 0; round < 9; round += 1)
      for (const [kind, attempt] of Object.entries(kinds)) {
        const start = performance.now();
        const response = await attempt();
        times[kind]?.push(performance.now() - start);
        answers.add(`${response.status} ${await response.text()}`);
        if (round % 4 === 3) await rows("delete from endpoint_rate_limits");
      }
    expect(answers.size).toBe(1);
    expect([...answers][0]).toMatch(/^401 .*INVALID_EMAIL_OR_PASSWORD/);
    const wrongPassword = median(times.known ?? []);
    // Without the password hash an answer takes a small part of the time.
    for (const kind of ["unknown", "withdrawn"]) {
      expect(median(times[kind] ?? []), kind).toBeGreaterThan(wrongPassword * 0.5);
      expect(median(times[kind] ?? []), kind).toBeLessThan(wrongPassword * 2);
    }
  }, 30_000);

  it("answers a reset request before the email is sent", async () => {
    const { email } = await account();
    let send = () => undefined as void;
    let started = false;
    mail.before = () => {
      started = true;
      return new Promise<void>((resolve) => (send = resolve));
    };
    const response = await askForReset(email);
    expect(response.status).toBe(200);
    expect(await emails.list(email)).not.toContainEqual(
      expect.objectContaining({ purpose: "password-reset" })
    );
    await vi.waitFor(() => expect(started).toBe(true));
    send();
    expect(await mailbox(email, "password-reset")).toHaveLength(1);
  });

  it("logs a failed reset email as a code and still answers 200", async () => {
    const { email } = await account();
    mail.before = () => Promise.reject(new Error(`provider refused ${email}`));
    expect((await askForReset(email)).status).toBe(200);
    expect(await mailbox(email, "password-reset")).toEqual([]);
    expect(logged.join("\n")).toContain("email.password_reset_failed code=Error");
    expect(logged.join("\n")).not.toContain(email);
  });
});

describe("verification emails", () => {
  it("says EMAIL_NOT_VERIFIED only after the right password and sends the email again", async () => {
    const { email } = await account({ verified: false });
    const wrong = await signIn(email, WRONG);
    expect([wrong.status, (await wrong.json()).code]).toEqual([401, "INVALID_EMAIL_OR_PASSWORD"]);
    const right = await signIn(email, PASSWORD);
    expect([right.status, (await right.json()).code]).toEqual([403, "EMAIL_NOT_VERIFIED"]);

    const before = (await mailbox(email, "email-verification")).length;
    for (let request = 0; request < ACCOUNT_EMAIL_LIMITS.perRecipientPerHour + 1; request += 1)
      expect((await askForVerification(email)).status).toBe(200);
    const sent = await mailbox(email, "email-verification");
    expect(sent).toHaveLength(before + ACCOUNT_EMAIL_LIMITS.perRecipientPerHour);

    const verified = await auth.handler(new Request(sent[0]!.actionUrl, { redirect: "manual" }));
    expect(verified.status).toBe(302);
    expect(verified.headers.get("location")).toMatch(/\/login\?verified=1$/);
    expect((await signIn(email, PASSWORD)).status).toBe(200);
  });

  it("sends nothing to an unknown, verified or withdrawn address, with the same answer", async () => {
    const verified = await account();
    const withdrawn = await account({ verified: false, admitted: false });
    const sentBefore = (await mailbox(withdrawn.email, "email-verification")).length;
    const unknown = `nobody-${randomUUID()}@example.invalid`;
    const answers = new Set<string>();
    for (const email of [verified.email, withdrawn.email, unknown]) {
      const response = await askForVerification(email);
      answers.add(`${response.status} ${await response.text()}`);
    }
    expect(answers.size).toBe(1);
    expect(await mailbox(withdrawn.email, "email-verification")).toHaveLength(sentBefore);
    expect(await mailbox(unknown, "email-verification")).toEqual([]);
  });

  it("keeps a verification link working for 24 hours", async () => {
    const { id, email } = await account({ verified: false });
    const [message] = await mailbox(email, "email-verification");
    const open = async (time: number) => {
      vi.useFakeTimers({ now: time, toFake: ["Date"] });
      const response = await auth.handler(new Request(message!.actionUrl, { redirect: "manual" }));
      vi.useRealTimers();
      const [user] = await rows<{ email_verified: boolean }>(
        "select email_verified from users where id = $1",
        [id]
      );
      return { location: response.headers.get("location"), verified: user?.email_verified };
    };
    const start = Date.now();
    const late = await open(start + DAY + 60_000);
    expect(late.verified).toBe(false);
    expect(late.location).toMatch(/error=token_expired/i);
    expect((await open(start + DAY - 60_000)).verified).toBe(true);
  });

  it("tells the new person when the registration email could not be sent", async () => {
    const [inviter] = await rows<{ id: string }>(
      "insert into users (name, email, email_verified, role, application_access_enabled) values ('Synthetic Inviter', $1, true, 'administrator', true) returning id",
      [`inviter-${randomUUID()}@example.invalid`]
    );
    const accept = async () => {
      const email = `invitee-${randomUUID()}@example.invalid`;
      const { token } = await invitations.issue({
        email,
        expiresAt: new Date(Date.now() + 60_000),
        inviterUserId: inviter!.id
      });
      const response = await register(
        new Request(`${environment.APP_BASE_URL}/api/v1/auth/register`, {
          method: "POST",
          headers: { "content-type": "application/json", origin: environment.APP_BASE_URL },
          body: JSON.stringify({ email, name: "Synthetic Invitee", password: PASSWORD, token })
        })
      );
      return { email, status: response.status, body: await response.json() };
    };
    mail.before = () => Promise.reject(new Error("provider down"));
    const failed = await accept();
    expect(failed).toMatchObject({ status: 201, body: { data: { verificationEmailSent: false } } });
    // The account is there, and the sign-in page can send the email.
    mail.before = null;
    expect((await signIn(failed.email, PASSWORD)).status).toBe(403);
    expect((await askForVerification(failed.email)).status).toBe(200);
    expect(await mailbox(failed.email, "email-verification")).toHaveLength(1);

    expect(await accept()).toMatchObject({
      status: 201,
      body: { data: { verificationEmailSent: true } }
    });
  });
});

describe("reset links", () => {
  const openTokens = (userId: string) =>
    rows("select 1 from verifications where value = $1 and identifier like 'reset-password:%'", [
      userId
    ]);

  it("deletes every open reset link of the account with a reset, and nobody else's", async () => {
    const { id, email } = await account();
    const other = await account();
    for (const address of [email, email, other.email])
      expect((await askForReset(address)).status).toBe(200);
    const [newest, older] = await mailbox(email, "password-reset");
    expect(await openTokens(id)).toHaveLength(2);

    const reset = await call("/reset-password", {
      body: { newPassword: "Synthetic-security-456", token: resetToken(newest!.actionUrl) }
    });
    expect(reset.status).toBe(200);
    expect(await openTokens(id)).toEqual([]);
    expect(await openTokens(other.id)).toHaveLength(1);
    const again = await call("/reset-password", {
      body: { newPassword: "Synthetic-security-789", token: resetToken(older!.actionUrl) }
    });
    expect([again.status, (await again.json()).code]).toEqual([400, "INVALID_TOKEN"]);
    expect((await signIn(email, "Synthetic-security-456")).status).toBe(200);
  });

  it("deletes them with a password change in Settings too", async () => {
    const { id, email } = await account();
    await askForReset(email);
    await mailbox(email, "password-reset");
    expect(await openTokens(id)).toHaveLength(1);
    const cookie = cookieOf(await signIn(email, PASSWORD));
    const changed = await call("/change-password", {
      cookie,
      body: { currentPassword: PASSWORD, newPassword: "Synthetic-security-456" }
    });
    expect(changed.status).toBe(200);
    expect(await openTokens(id)).toEqual([]);
  });
});

describe("the longest session", () => {
  it("moves the end with use, but never past 90 days after the sign-in", async () => {
    const { id, email } = await account();
    const start = Date.now();
    vi.useFakeTimers({ now: start, toFake: ["Date"] });
    const cookie = cookieOf(await signIn(email, PASSWORD));
    const day = async (number: number) => {
      vi.setSystemTime(start + number * DAY);
      const session = (await (await call("/get-session", { cookie })).json()) as unknown;
      const [row] = await rows<{ expires_at: Date }>(
        "select expires_at from sessions where user_id = $1",
        [id]
      );
      return {
        signedIn: session !== null,
        endsOnDay: row ? Math.round((row.expires_at.getTime() - start) / DAY) : null
      };
    };
    expect(await day(0)).toEqual({ signedIn: true, endsOnDay: 30 });
    expect(await day(25)).toEqual({ signedIn: true, endsOnDay: 55 });
    expect(await day(50)).toEqual({ signedIn: true, endsOnDay: 80 });
    expect(await day(75)).toEqual({ signedIn: true, endsOnDay: SESSION_MAX_DAYS });
    expect(await day(89)).toEqual({ signedIn: true, endsOnDay: SESSION_MAX_DAYS });
    expect((await day(91)).signedIn).toBe(false);
  });

  const daysLeft = async (id: string) => {
    const [row] = await rows<{ days: number }>(
      "select extract(epoch from expires_at - now())::float8 / 86400 as days from sessions where user_id = $1",
      [id]
    );
    return row?.days ?? Number.NaN;
  };
  const signedInSince80Days = async () => {
    const { id, email } = await account();
    const cookie = cookieOf(await signIn(email, PASSWORD));
    await rows(
      "update sessions set created_at = now() - interval '80 days', expires_at = now() + interval '10 days' where user_id = $1",
      [id]
    );
    return { id, cookie };
  };

  it("keeps the first sign-in's end when turning two-factor sign-in on replaces the session", async () => {
    const { id, cookie } = await signedInSince80Days();
    const setup = await call("/two-factor/enable", { cookie, body: { password: PASSWORD } });
    expect(setup.status).toBe(200);
    const { totpURI } = (await setup.json()) as { totpURI: string };
    const confirmed = await call("/two-factor/verify-totp", {
      cookie,
      body: { code: totpCode(setupKeyOf(totpURI)) }
    });
    expect(confirmed.status).toBe(200);
    expect(await daysLeft(id)).toBeGreaterThan(9.9);
    expect(await daysLeft(id)).toBeLessThanOrEqual(10);
  });

  it("starts anew with a password change, which asks for the password", async () => {
    const { id, cookie } = await signedInSince80Days();
    const changed = await call("/change-password", {
      cookie,
      body: { currentPassword: PASSWORD, newPassword: "Synthetic-security-456" }
    });
    expect(changed.status).toBe(200);
    expect(Math.round(await daysLeft(id))).toBe(30);
  });
});

describe("origin and redirect checks", () => {
  const attacker = "https://attacker.invalid";

  it("refuses sign-in and reset requests from another origin", async () => {
    const { email } = await account();
    for (const [path, body] of [
      ["/sign-in/email", { email, password: PASSWORD }],
      ["/request-password-reset", { email, redirectTo: "/reset-password" }],
      ["/reset-password", { newPassword: PASSWORD, token: "a".repeat(24) }],
      ["/send-verification-email", { email }]
    ] as const) {
      const response = await call(path, { origin: attacker, body, cookie: "synthetic=1" });
      expect([path, response.status]).toEqual([path, 403]);
      expect(JSON.stringify(await response.json())).toMatch(/INVALID_ORIGIN/);
    }
    // A refused origin is logged as a code, without the value from the request.
    expect(logged.join("\n")).toContain("auth.invalid_origin");
    expect(logged.join("\n")).not.toContain("attacker.invalid");
  });

  it("refuses redirects to another site", async () => {
    const { email } = await account({ verified: false });
    for (const [path, body, code] of [
      [
        "/sign-in/email",
        { email, password: PASSWORD, callbackURL: `${attacker}/` },
        "INVALID_CALLBACK_URL"
      ],
      [
        "/request-password-reset",
        { email, redirectTo: `${attacker}/reset-password` },
        "INVALID_REDIRECT_URL"
      ],
      [
        "/send-verification-email",
        { email, callbackURL: "//attacker.invalid" },
        "INVALID_CALLBACK_URL"
      ]
    ] as const) {
      const response = await call(path, { body });
      expect([path, response.status, (await response.json()).code]).toEqual([path, 403, code]);
    }
    const link = await call(
      `/reset-password/${"a".repeat(24)}?callbackURL=${encodeURIComponent(attacker)}`
    );
    expect(link.status).toBe(403);
  });

  it("has no route that changes the account's name or picture", async () => {
    const { id, email } = await account();
    const cookie = cookieOf(await signIn(email, PASSWORD));
    const response = await call("/update-user", { cookie, body: { name: "Changed" } });
    expect(response.status).toBe(404);
    expect(await rows("select name from users where id = $1", [id])).toEqual([
      { name: "Synthetic Security Owner" }
    ]);
  });
});

describe("what a database failure leaves in the log", () => {
  it("logs a code, never the token, the address or the statement", async () => {
    const { email } = await account();
    const cookie = cookieOf(await signIn(email, PASSWORD));
    const token = decodeURIComponent(cookie).match(/session_token=([^.;]+)/)?.[1] ?? "";
    expect(token.length).toBeGreaterThan(20);
    await rows("alter table sessions rename to sessions_unavailable");
    let status: number;
    let body: string;
    try {
      const response = await call("/get-session", { cookie });
      status = response.status;
      body = await response.text();
    } finally {
      await rows("alter table sessions_unavailable rename to sessions");
    }
    expect(status).toBe(500);
    const output = logged.join("\n");
    expect(output).toContain("42P01");
    for (const text of [output, body]) {
      expect(text).not.toContain(token);
      expect(text).not.toContain(email);
      expect(text).not.toMatch(/select |params/i);
    }
    // The person's session itself is unharmed.
    expect((await (await call("/get-session", { cookie })).json()).user.email).toBe(email);
  });

  it("does the same for a reset token in a failing request", async () => {
    const token = randomBytes(18).toString("base64url");
    await rows("alter table verifications rename to verifications_unavailable");
    try {
      const response = await call("/reset-password", { body: { newPassword: PASSWORD, token } });
      expect(response.status).toBe(500);
      expect(await response.text()).not.toContain(token);
    } finally {
      await rows("alter table verifications_unavailable rename to verifications");
    }
    expect(logged.join("\n")).toContain("42P01");
    expect(logged.join("\n")).not.toContain(token);
  });
});
