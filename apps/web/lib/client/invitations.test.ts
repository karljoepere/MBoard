import { afterEach, describe, expect, it, vi } from "vitest";

import { issueInvitation, revokeInvitation } from "./invitations";

afterEach(() => vi.unstubAllGlobals());

function respond(answer: () => Promise<Response>) {
  vi.stubGlobal("fetch", vi.fn(answer));
}

// M11b: the form stayed on "Issuing…" after a failed request.
describe("issuing an invitation", () => {
  it("returns the link", async () => {
    respond(async () => Response.json({ data: { invitationUrl: "http://x.invalid/a" } }));
    expect(await issueInvitation("a@example.invalid")).toEqual({
      ok: true,
      url: "http://x.invalid/a"
    });
  });

  it("says when the person already has an account (M12g)", async () => {
    const message = "This person already has an account; give access back in Administration.";
    respond(async () =>
      Response.json({ error: { code: "access_withdrawn", message } }, { status: 409 })
    );
    expect(await issueInvitation("a@example.invalid")).toEqual({ ok: false, message });
  });

  it("settles without a link whenever the request fails", async () => {
    const notIssued = { ok: false, message: "Invitation could not be issued." };
    respond(() => Promise.reject(new TypeError("Failed to fetch")));
    expect(await issueInvitation("a@example.invalid")).toEqual(notIssued);
    expect(await revokeInvitation("id")).toBe(false);
    respond(async () => new Response("<h1>Bad gateway</h1>", { status: 502 }));
    expect(await issueInvitation("a@example.invalid")).toEqual(notIssued);
    expect(await revokeInvitation("id")).toBe(false);
    respond(async () => new Response("not json"));
    expect(await issueInvitation("a@example.invalid")).toEqual(notIssued);
    respond(async () => Response.json({ error: { code: "x" } }, { status: 400 }));
    expect(await issueInvitation("a@example.invalid")).toEqual(notIssued);
    respond(async () => Response.json(null));
    expect(await issueInvitation("a@example.invalid")).toEqual(notIssued);
  });
});
