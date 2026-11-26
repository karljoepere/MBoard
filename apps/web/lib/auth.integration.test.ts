import { randomUUID } from "node:crypto";

import { afterAll, describe, expect, it } from "vitest";
import {
  createDatabase,
  DevelopmentEmailRepository,
  InvitationRepository,
  users
} from "@mboard/db";

import { POST as registerInvitation } from "@/app/api/v1/auth/register/route";
import { auth } from "@/lib/auth";
import { database } from "@/lib/server/database";
import { getServerEnvironment } from "@/lib/server/env";

const environment = getServerEnvironment();
const migrationUrl = process.env.DATABASE_MIGRATION_URL;
if (!migrationUrl) throw new Error("Auth integration tests require DATABASE_MIGRATION_URL.");
const administrative = createDatabase(migrationUrl);
const invitations = new InvitationRepository(database.db);
const emails = new DevelopmentEmailRepository(database.db);

function authRequest(path: string, body?: unknown, cookie?: string, internal = false) {
  const headers = new Headers();
  if (body !== undefined) headers.set("content-type", "application/json");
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
      role: "administrator"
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
        headers: { "content-type": "application/json", "x-real-ip": "192.0.2.10" },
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
        headers: { "content-type": "application/json", "x-real-ip": "192.0.2.11" },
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
    const session = await auth.handler(authRequest("/get-session", undefined, cookie ?? undefined));
    expect(session.status).toBe(200);
    expect((await session.json())?.user?.email).toBe(invitation.email);

    const resetRequest = await auth.handler(
      authRequest("/request-password-reset", {
        email: invitation.email,
        redirectTo: `${environment.APP_BASE_URL}/reset-password`
      })
    );
    expect(resetRequest.status).toBe(200);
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
});
