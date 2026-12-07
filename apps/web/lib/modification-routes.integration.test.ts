import { beforeEach, describe, expect, it, vi } from "vitest";

import { getServerEnvironment } from "@/lib/server/env";

/*
 * The modification routes check sign-in before any other work: an anonymous request gets 401
 * without parsing the body or touching the service. The session and the services are mocked, so
 * this suite needs no database.
 */

const service = vi.hoisted(() => ({
  view: vi.fn(),
  choices: vi.fn(),
  create: vi.fn(),
  update: vi.fn(),
  delete: vi.fn()
}));
const session = vi.hoisted(() => ({ currentPrincipal: vi.fn() }));

vi.mock("@/lib/server/session", () => session);
vi.mock("@/lib/server/services", () => ({ modificationService: service }));

const collection = await import("@/app/api/v1/vehicles/[vehicleId]/modifications/route");
const item = await import("@/app/api/v1/vehicles/[vehicleId]/modifications/[modificationId]/route");

const vehicleId = "4b3c1a2e-0f6d-4c8e-9a71-2d5e6f708192";
const modificationId = "8c2d0e4f-6a1b-4f3c-8d5e-7a9b0c1d2e3f";
const listContext = { params: Promise.resolve({ vehicleId }) };
const itemContext = { params: Promise.resolve({ vehicleId, modificationId }) };
// Same-origin requests (the configured APP_BASE_URL), so a 401 can only come from the session check.
const origin = new URL(getServerEnvironment().APP_BASE_URL).origin;
const url = `${origin}/api/v1/vehicles/${vehicleId}/modifications`;

function request(method: string, body?: unknown, target = url): Request {
  return new Request(target, {
    method,
    headers: { origin, "content-type": "application/json" },
    ...(body === undefined ? {} : { body: JSON.stringify(body) })
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  session.currentPrincipal.mockResolvedValue(null);
});

describe("modification routes without a session", () => {
  it("answer 401 before any work on every method", async () => {
    const responses = await Promise.all([
      collection.GET(request("GET"), listContext),
      collection.POST(request("POST", { anything: true }), listContext),
      item.PATCH(request("PATCH", { anything: true }, `${url}/${modificationId}`), itemContext),
      item.DELETE(request("DELETE", undefined, `${url}/${modificationId}`), itemContext)
    ]);
    for (const response of responses) {
      expect(response.status).toBe(401);
      expect(await response.json()).toMatchObject({ error: { code: "unauthorized" } });
      expect(response.headers.get("cache-control")).toBe("private, no-store");
    }
    for (const method of Object.values(service)) expect(method).not.toHaveBeenCalled();
  });

  it("refuse a malformed identifier for a signed-in user without calling the service", async () => {
    session.currentPrincipal.mockResolvedValue({
      userId: "0b7e5f4a-3c2d-4e1f-8a9b-0c1d2e3f4a5b",
      role: "member",
      email: "synthetic@example.invalid"
    });
    const response = await collection.GET(request("GET"), {
      params: Promise.resolve({ vehicleId: "not-a-uuid" })
    });
    expect(response.status).toBe(400);
    expect(service.choices).not.toHaveBeenCalled();
  });
});
