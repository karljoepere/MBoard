import { randomUUID } from "node:crypto";

import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  createDatabase,
  DevelopmentEmailRepository,
  IdentityRepository,
  InvitationRepository,
  users
} from "@mboard/db";

import { POST as registerInvitation } from "@/app/api/v1/auth/register/route";
import { auth } from "@/lib/auth";
import { backgroundTasksSettled } from "@/lib/server/background-tasks";
import { database } from "@/lib/server/database";
import { getServerEnvironment } from "@/lib/server/env";

const environment = getServerEnvironment();
const migrationUrl = process.env.DATABASE_MIGRATION_URL;
if (!migrationUrl) throw new Error("Auth integration tests require DATABASE_MIGRATION_URL.");
const administrative = createDatabase(migrationUrl);
const invitations = new InvitationRepository(database.db);
const emails = new DevelopmentEmailRepository(database.db);
const identities = new IdentityRepository(database.db);

function authRequest(path: string, body?: unknown, cookie?: string, internal = false) {
  const headers = new Headers();
  if (body !== undefined) {
    headers.set("content-type", "application/json");
    headers.set("origin", environment.APP_BASE_URL);
  }
  if (cookie) headers.set("cookie", cookie);
  if (internal) headers.set("x-mboard-internal-auth", environment.MBOARD_INTERNAL_AUTH_SECRET);
  return new Request(`${environment.APP_BASE_URL}/api/auth${path}`, {
    method: body === undefined ? "GET" : "POST",
    headers,
    ...(body === undefined ? {} : { body: JSON.stringify(body) })
  });
}

afterAll(async () => {
  await Promise.all([administrative.pool.end(), database.pool.end()]);
});

describe("invite-only Better Auth flow", () => {
  it("rejects registration requests without the configured same Origin", async () => {
    const response = await registerInvitation(
      new Request(`${environment.APP_BASE_URL}/api/v1/auth/register`, {
        method: "POST",
        headers: { "content-type": "application/json", origin: "https://attacker.invalid" },
        body: JSON.stringify({
          email: "origin-rejection@example.invalid",
          name: "Rejected Origin",
          password: "Synthetic-password-123",
          token: "a".repeat(43)
        })
      })
    );
    expect(response.status).toBe(403);
    expect((await response.json()).error.code).toBe("invalid_origin");
  });

  it("blocks the public signup endpoint even when called directly", async () => {
    const response = await auth.handler(
      authRequest("/sign-up/email", {
        email: "direct-signup@example.invalid",
        name: "Blocked Direct Signup",
        password: "Synthetic-password-123"
      })
    );
    expect(response.status).toBe(403);
  });

  it("registers once through an invitation, requires verification, persists and revokes sessions", async () => {
    const inviterId = randomUUID();
    await administrative.db.insert(users).values({
      id: inviterId,
      email: "auth-inviter@example.invalid",
      emailVerified: true,
      name: "Synthetic Auth Inviter",
      role: "administrator",
      applicationAccessEnabled: true
    });
    const invitation = await invitations.issue({
      email: "auth-invitee@example.invalid",
      expiresAt: new Date(Date.now() + 60_000),
      inviterUserId: inviterId
    });
    const password = "Synthetic-password-123";
    const registration = await registerInvitation(
      new Request(`${environment.APP_BASE_URL}/api/v1/auth/register`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: environment.APP_BASE_URL
        },
        body: JSON.stringify({
          email: invitation.email,
          name: "Synthetic Auth Invitee",
          password,
          token: invitation.token
        })
      })
    );
    expect(registration.status).toBe(201);

    const replay = await registerInvitation(
      new Request(`${environment.APP_BASE_URL}/api/v1/auth/register`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: environment.APP_BASE_URL
        },
        body: JSON.stringify({
          email: invitation.email,
          name: "Replay",
          password,
          token: invitation.token
        })
      })
    );
    expect(replay.status).toBe(400);

    const beforeVerification = await auth.handler(
      authRequest("/sign-in/email", { email: invitation.email, password, rememberMe: true })
    );
    expect(beforeVerification.status).toBeGreaterThanOrEqual(400);

    const captured = await emails.list(invitation.email);
    const verification = captured.find((message) => message.purpose === "email-verification");
    expect(verification).toBeDefined();
    const verified = await auth.handler(
      new Request(verification!.actionUrl, { redirect: "manual" })
    );
    expect([302, 303, 307]).toContain(verified.status);

    const signedIn = await auth.handler(
      authRequest("/sign-in/email", { email: invitation.email, password, rememberMe: true })
    );
    expect(signedIn.status).toBe(200);
    const cookie = signedIn.headers.get("set-cookie");
    expect(cookie).toContain("better-auth.session_token");
    const signedInBody = (await signedIn.clone().json()) as { token: string };
    const session = await auth.handler(authRequest("/get-session", undefined, cookie ?? undefined));
    expect(session.status).toBe(200);
    expect((await session.json())?.user?.email).toBe(invitation.email);

    const freshSessions = await auth.handler(
      authRequest("/list-sessions", undefined, cookie ?? undefined)
    );
    expect(freshSessions.status).toBe(200);
    expect(
      ((await freshSessions.json()) as Array<{ token: string }>).some(
        ({ token }) => token === signedInBody.token
      )
    ).toBe(true);

    await administrative.pool.query("update sessions set created_at = $1 where token = $2", [
      new Date(Date.now() - 25 * 60 * 60_000),
      signedInBody.token
    ]);
    const staleSessions = await auth.handler(
      authRequest("/list-sessions", undefined, cookie ?? undefined)
    );
    expect(staleSessions.status).toBe(403);
    expect((await staleSessions.json()).code).toBe("SESSION_NOT_FRESH");

    const freshSignIn = await auth.handler(
      authRequest("/sign-in/email", { email: invitation.email, password, rememberMe: true })
    );
    expect(freshSignIn.status).toBe(200);
    const freshCookie = freshSignIn.headers.get("set-cookie");
    const freshSignInBody = (await freshSignIn.clone().json()) as { token: string };
    const restoredSessions = await auth.handler(
      authRequest("/list-sessions", undefined, freshCookie ?? undefined)
    );
    expect(restoredSessions.status).toBe(200);

    const foreignToken = `foreign-${randomUUID()}`;
    await administrative.pool.query(
      "insert into sessions (token, user_id, expires_at) values ($1, $2, $3)",
      [foreignToken, inviterId, new Date(Date.now() + 60 * 60_000)]
    );
    const foreignRevoke = await auth.handler(
      authRequest("/revoke-session", { token: foreignToken }, freshCookie ?? undefined)
    );
    expect(foreignRevoke.status).toBe(200);
    const foreignSession = await administrative.pool.query(
      "select token from sessions where token = $1",
      [foreignToken]
    );
    expect(foreignSession.rowCount).toBe(1);

    const oldSessionRevoke = await auth.handler(
      authRequest("/revoke-session", { token: signedInBody.token }, freshCookie ?? undefined)
    );
    expect(oldSessionRevoke.status).toBe(200);
    expect((await oldSessionRevoke.json()).status).toBe(true);
    const confirmedSessions = await auth.handler(
      authRequest("/list-sessions", undefined, freshCookie ?? undefined)
    );
    expect(confirmedSessions.status).toBe(200);
    expect(
      ((await confirmedSessions.json()) as Array<{ token: string }>).some(
        ({ token }) => token === signedInBody.token
      )
    ).toBe(false);

    const currentSessionRevoke = await auth.handler(
      authRequest("/revoke-session", { token: freshSignInBody.token }, freshCookie ?? undefined)
    );
    expect(currentSessionRevoke.status).toBe(200);
    const revokedCurrentSession = await auth.handler(
      authRequest("/get-session", undefined, freshCookie ?? undefined)
    );
    expect(await revokedCurrentSession.json()).toBeNull();

    const resetRequest = await auth.handler(
      authRequest("/request-password-reset", {
        email: invitation.email,
        redirectTo: `${environment.APP_BASE_URL}/reset-password`
      })
    );
    expect(resetRequest.status).toBe(200);
    await backgroundTasksSettled();
    const resetMessages = await emails.list(invitation.email);
    const reset = resetMessages.find((message) => message.purpose === "password-reset");
    expect(reset).toBeDefined();
    const resetLink = await auth.handler(new Request(reset!.actionUrl, { redirect: "manual" }));
    const resetLocation = resetLink.headers.get("location");
    expect(resetLocation).toBeTruthy();
    const token = new URL(resetLocation!, environment.APP_BASE_URL).searchParams.get("token");
    expect(token).toBeTruthy();
    const newPassword = "Synthetic-new-password-456";
    const resetResponse = await auth.handler(
      authRequest("/reset-password", { newPassword, token })
    );
    expect(resetResponse.status).toBe(200);

    const revokedSession = await auth.handler(
      authRequest("/get-session", undefined, cookie ?? undefined)
    );
    expect(await revokedSession.json()).toBeNull();
    const oldPassword = await auth.handler(
      authRequest("/sign-in/email", { email: invitation.email, password, rememberMe: true })
    );
    expect(oldPassword.status).toBeGreaterThanOrEqual(400);
    const newPasswordLogin = await auth.handler(
      authRequest("/sign-in/email", {
        email: invitation.email,
        password: newPassword,
        rememberMe: true
      })
    );
    expect(newPasswordLogin.status).toBe(200);
  });

  it("blocks a verified orphan account and safely replaces it on an invitation retry", async () => {
    const email = "interrupted-route@example.invalid";
    const password = "Synthetic-password-123";
    const pending = await auth.api.signUpEmail({
      body: { email, name: "Interrupted Registration", password },
      headers: new Headers({
        "x-mboard-internal-auth": environment.MBOARD_INTERNAL_AUTH_SECRET
      })
    });
    const pendingMessages = await emails.list(email);
    const pendingVerification = pendingMessages.find(
      (message) => message.purpose === "email-verification"
    );
    expect(pendingVerification).toBeDefined();
    await auth.handler(new Request(pendingVerification!.actionUrl, { redirect: "manual" }));
    expect(await identities.getPrincipal(pending.user.id)).toBeNull();
    const blocked = await auth.handler(
      authRequest("/sign-in/email", { email, password, rememberMe: true })
    );
    expect(blocked.status).toBe(401);

    const inviterId = randomUUID();
    await administrative.db.insert(users).values({
      id: inviterId,
      email: "retry-inviter@example.invalid",
      emailVerified: true,
      name: "Synthetic Retry Inviter",
      role: "administrator",
      applicationAccessEnabled: true
    });
    const invitation = await invitations.issue({
      email,
      expiresAt: new Date(Date.now() + 60_000),
      inviterUserId: inviterId
    });
    const retried = await registerInvitation(
      new Request(`${environment.APP_BASE_URL}/api/v1/auth/register`, {
        method: "POST",
        headers: { "content-type": "application/json", origin: environment.APP_BASE_URL },
        body: JSON.stringify({
          email,
          name: "Retried Registration",
          password,
          token: invitation.token
        })
      })
    );
    expect(retried.status).toBe(201);
    const replacement = await administrative.pool.query<{
      id: string;
      application_access_enabled: boolean;
    }>("select id, application_access_enabled from users where email = $1", [email]);
    expect(replacement.rows[0]?.id).not.toBe(pending.user.id);
    expect(replacement.rows[0]?.application_access_enabled).toBe(true);
  });
});

describe("change password (Better Auth's own endpoint)", () => {
  const original = "Synthetic-original-123";
  const replacement = "Synthetic-replacement-456";

  // Better Auth allows three password changes per ten seconds; each test starts in its own window.
  let clock = Date.now();
  beforeEach(() => {
    clock += 11_000;
    vi.useFakeTimers({ now: clock, toFake: ["Date"] });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  /** A verified, admitted account with a password, made the way registration makes it. */
  async function account(): Promise<{ id: string; email: string }> {
    const email = `change-password-${randomUUID()}@example.invalid`;
    const created = await auth.api.signUpEmail({
      body: { email, name: "Synthetic Password Owner", password: original },
      headers: new Headers({ "x-mboard-internal-auth": environment.MBOARD_INTERNAL_AUTH_SECRET })
    });
    await administrative.pool.query(
      "update users set email_verified = true, application_access_enabled = true where id = $1",
      [created.user.id]
    );
    return { id: created.user.id, email };
  }
  const signIn = (email: string, password: string) =>
    auth.handler(authRequest("/sign-in/email", { email, password, rememberMe: true }));
  async function cookieFor(email: string): Promise<string> {
    const response = await signIn(email, original);
    expect(response.status).toBe(200);
    return response.headers.get("set-cookie") ?? "";
  }
  const change = (cookie: string | undefined, body: Record<string, unknown>) =>
    auth.handler(authRequest("/change-password", body, cookie));
  const sessionOf = async (cookie: string) =>
    (await auth.handler(authRequest("/get-session", undefined, cookie))).json();
  const audits = async (userId: string) =>
    (
      await administrative.pool.query<{ safe_summary: string }>(
        "select safe_summary from audit_records where owner_id = $1 and action = 'account.password_changed'",
        [userId]
      )
    ).rows;

  it("changes the password, always signs out other sessions and audits without secrets", async () => {
    const { id, email } = await account();
    const other = await cookieFor(email);
    const current = await cookieFor(email);
    // The caller can't ask to keep other sessions.
    const response = await change(current, {
      currentPassword: original,
      newPassword: replacement,
      revokeOtherSessions: false
    });
    expect(response.status).toBe(200);
    const renewed = response.headers.get("set-cookie") ?? "";
    expect(renewed).toContain("better-auth.session_token");

    expect(await sessionOf(other)).toBeNull();
    expect((await sessionOf(renewed))?.user?.email).toBe(email);
    const remaining = await administrative.pool.query("select 1 from sessions where user_id = $1", [
      id
    ]);
    expect(remaining.rowCount).toBe(1);
    expect((await signIn(email, original)).status).toBe(401);
    expect((await signIn(email, replacement)).status).toBe(200);

    const recorded = await audits(id);
    expect(recorded).toHaveLength(1);
    expect(JSON.stringify(recorded)).not.toContain("Synthetic-");
  });

  it("refuses a wrong current password, a rule violation and an anonymous request", async () => {
    const { id, email } = await account();
    const other = await cookieFor(email);
    const current = await cookieFor(email);

    const wrong = await change(current, {
      currentPassword: "Synthetic-wrong-000",
      newPassword: replacement
    });
    expect([wrong.status, (await wrong.json()).code]).toEqual([400, "INVALID_PASSWORD"]);
    const short = await change(current, { currentPassword: original, newPassword: "short" });
    expect([short.status, (await short.json()).code]).toEqual([400, "PASSWORD_TOO_SHORT"]);
    const anonymous = await change(undefined, {
      currentPassword: original,
      newPassword: replacement
    });
    expect(anonymous.status).toBe(401);
    // Guessing is limited: the fourth request in a row is refused before it is even looked at.
    const limited = await change(current, { currentPassword: original, newPassword: replacement });
    expect(limited.status).toBe(429);

    // Nothing changed: both sessions and the old password still work, and nothing is audited.
    expect((await sessionOf(other))?.user?.email).toBe(email);
    expect((await signIn(email, original)).status).toBe(200);
    expect(await audits(id)).toEqual([]);
  });

  it("works with a session that is no longer fresh", async () => {
    const { id, email } = await account();
    const cookie = await cookieFor(email);
    await administrative.pool.query("update sessions set created_at = $1 where user_id = $2", [
      new Date(Date.now() - 25 * 60 * 60_000),
      id
    ]);
    const response = await change(cookie, { currentPassword: original, newPassword: replacement });
    expect(response.status).toBe(200);
  });
});
