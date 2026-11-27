import { describe, expect, it, vi } from "vitest";

import {
  BmwProviderError,
  DeterministicMockBmwProvider,
  PersonalBmwCarDataProvider,
  createPkce
} from "./bmw-provider";

function json(body: unknown, status = 200, headers?: Record<string, string>): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", ...headers }
  });
}

function jwt(exp: number): string {
  return `header.${Buffer.from(JSON.stringify({ exp })).toString("base64url")}.signature`;
}

describe("BMW personal provider", () => {
  it("generates a cryptographically shaped S256 PKCE pair", () => {
    const first = createPkce();
    const second = createPkce();
    expect(first.verifier).toMatch(/^[A-Za-z0-9_-]{43,128}$/);
    expect(first.challenge).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(first.verifier).not.toBe(second.verifier);
  });

  it("initiates device authorization and validates the verification destination", async () => {
    const transport = vi.fn(async (url: string, init: RequestInit) => {
      void url;
      void init;
      return json({
        device_code: "server-device-code",
        user_code: "ABCD-EFGH",
        verification_uri: "https://customer.bmwgroup.com/device",
        interval: 5,
        expires_in: 600
      });
    });
    const provider = new PersonalBmwCarDataProvider("synthetic-client", transport);
    const authorization = await provider.initiateDeviceAuthorization(
      new Date("2026-11-26T10:00:00Z")
    );
    expect(authorization).toMatchObject({ userCode: "ABCD-EFGH", pollIntervalSeconds: 5 });
    expect(authorization.expiresAt.toISOString()).toBe("2026-11-26T10:10:00.000Z");
    const firstCall = transport.mock.calls[0];
    expect(String(firstCall?.[1].body)).not.toContain(authorization.codeVerifier);

    const malicious = new PersonalBmwCarDataProvider("synthetic-client", async () =>
      json({
        device_code: "device",
        user_code: "code",
        verification_uri: "https://attacker.invalid/device",
        interval: 5,
        expires_in: 600
      })
    );
    await expect(malicious.initiateDeviceAuthorization()).rejects.toThrow(/unapproved URL/i);
  });

  it.each([
    ["authorization_pending", { pending: true, slowDownSeconds: 0 }],
    ["slow_down", { pending: true, slowDownSeconds: 5 }]
  ])("handles %s polling responses", async (error, expected) => {
    const provider = new PersonalBmwCarDataProvider("synthetic-client", async () =>
      json({ error }, 400)
    );
    await expect(
      provider.pollDeviceAuthorization(
        {
          deviceCode: "device",
          codeVerifier: "verifier",
          expiresAt: new Date("2026-11-26T10:10:00Z")
        },
        new Date("2026-11-26T10:00:00Z")
      )
    ).resolves.toEqual(expected);
  });

  it.each([
    ["access_denied", "access_denied"],
    ["expired_token", "expired_token"]
  ])("fails closed for %s", async (error, code) => {
    const provider = new PersonalBmwCarDataProvider("synthetic-client", async () =>
      json({ error }, 400)
    );
    await expect(
      provider.pollDeviceAuthorization(
        {
          deviceCode: "device",
          codeVerifier: "verifier",
          expiresAt: new Date("2026-11-26T10:10:00Z")
        },
        new Date("2026-11-26T10:00:00Z")
      )
    ).rejects.toMatchObject({ code });
  });

  it("preserves an existing refresh token if refresh omits a replacement", async () => {
    const provider = new PersonalBmwCarDataProvider("synthetic-client", async () =>
      json({
        access_token: "new-access",
        id_token: jwt(1_795_691_600),
        expires_in: 3600,
        gcid: "synthetic-account",
        scope: "openid cardata:api:read"
      })
    );
    const priorExpiry = new Date("2026-12-01T10:00:00Z");
    const tokens = await provider.refreshTokens(
      "existing-refresh",
      new Date("2026-11-26T10:00:00Z"),
      priorExpiry
    );
    expect(tokens.refreshToken).toBe("existing-refresh");
    expect(tokens.accessTokenExpiresAt.toISOString()).toBe("2026-11-26T11:00:00.000Z");
    expect(tokens.refreshTokenExpiresAt).toEqual(priorExpiry);
    expect(tokens.refreshTokenReplaced).toBe(false);
  });

  it("reserves budget before every REST request and rejects unknown snapshot shapes", async () => {
    const reserve = vi.fn(async () => undefined);
    const transport = vi.fn(async (url: string, init: RequestInit) => {
      void url;
      void init;
      return json({ unexpected: [] });
    });
    const provider = new PersonalBmwCarDataProvider("synthetic-client", transport, reserve);
    await expect(
      provider.getSnapshot("token", "WBADUMMY000000001", "container")
    ).rejects.toMatchObject({ code: "invalid_response" });
    expect(reserve).toHaveBeenCalledTimes(1);
    expect(transport.mock.calls[0]?.[1]).toMatchObject({ redirect: "error" });
  });

  it("parses documented descriptor-keyed REST telemetry without merging timestamps", async () => {
    const provider = new PersonalBmwCarDataProvider("synthetic-client", async () =>
      json({
        telematicData: {
          "vehicle.drivetrain.fuelSystem.remainingFuel": {
            timestamp: "2026-11-26T09:54:15.000Z",
            unit: null,
            value: "31"
          },
          "vehicle.vehicle.travelledDistance": {
            timestamp: "2026-11-26T09:55:16.000Z",
            unit: "km",
            value: "65000"
          },
          "vehicle.drivetrain.fuelSystem.level": {
            timestamp: null,
            unit: "%",
            value: null
          },
          "vehicle.cabin.infotainment.navigation.currentLocation.latitude": {
            timestamp: "2026-11-26T09:55:16.000Z",
            unit: "degrees",
            value: "59.0"
          }
        }
      })
    );
    const snapshot = await provider.getSnapshot(
      "synthetic-access",
      "WBADUMMY000000001",
      "synthetic-container"
    );
    expect(snapshot.measurements).toHaveLength(3);
    expect(snapshot.measurements.map(({ descriptor }) => descriptor)).not.toContain(
      "vehicle.cabin.infotainment.navigation.currentLocation.latitude"
    );
    expect(snapshot.measurements[1]).toMatchObject({
      descriptor: "vehicle.vehicle.travelledDistance",
      measuredAt: "2026-11-26T09:55:16.000Z",
      value: "65000"
    });
    expect(snapshot.measurements[2]).toMatchObject({
      descriptor: "vehicle.drivetrain.fuelSystem.level",
      measuredAt: null,
      value: null
    });
  });

  it("rejects legacy arrays, empty snapshots, and malformed known entries", async () => {
    const fixtures = [
      { telematicData: [] },
      { telematicData: {} },
      {
        telematicData: {
          "vehicle.vehicle.travelledDistance": {
            timestamp: "2026-11-26T09:55:16.000Z",
            unit: "km",
            value: "65000",
            unexpected: true
          }
        }
      }
    ];
    for (const fixture of fixtures) {
      const provider = new PersonalBmwCarDataProvider("synthetic-client", async () =>
        json(fixture)
      );
      await expect(
        provider.getSnapshot("token", "WBADUMMY000000001", "container")
      ).rejects.toMatchObject({ code: "invalid_response" });
    }
  });

  it("honors Retry-After and requires explicit container creation", async () => {
    const rateLimited = new PersonalBmwCarDataProvider("synthetic-client", async () =>
      json({}, 429, { "retry-after": "30" })
    );
    await expect(rateLimited.listVehicleMappings("token")).rejects.toMatchObject({
      code: "rate_limited",
      retryAfterSeconds: 30
    });

    const noContainers = new PersonalBmwCarDataProvider("synthetic-client", async () => json([]));
    await expect(
      noContainers.getOrCreateContainer("token", {
        name: "MBoard",
        descriptors: ["vehicle.vehicle.travelledDistance"],
        allowCreate: false
      })
    ).rejects.toBeInstanceOf(BmwProviderError);
  });

  it("treats dispatched container 5xx, lost responses, and malformed success as uncertain", async () => {
    for (const postResult of [
      async () => json({ error: "synthetic" }, 503),
      async () => {
        throw new TypeError("synthetic transport loss");
      },
      async () => json({})
    ]) {
      const marked = vi.fn(async () => undefined);
      const transport = vi.fn(async (_url: string, init: RequestInit) =>
        init.method === "POST" ? postResult() : json([])
      );
      const provider = new PersonalBmwCarDataProvider("synthetic-client", transport);
      await expect(
        provider.getOrCreateContainer("token", {
          name: "MBoard",
          descriptors: ["vehicle.vehicle.travelledDistance"],
          allowCreate: true,
          beforeCreateDispatch: marked
        })
      ).rejects.toMatchObject({ code: "container_creation_uncertain" });
      expect(marked).toHaveBeenCalledOnce();
    }
  });

  it("keeps conclusive container rejection distinct and does not dispatch if durable marking fails", async () => {
    const rejected = new PersonalBmwCarDataProvider("synthetic-client", async (_url, init) =>
      init.method === "POST" ? json({}, 403) : json([])
    );
    await expect(
      rejected.getOrCreateContainer("token", {
        name: "MBoard",
        descriptors: ["vehicle.vehicle.travelledDistance"],
        allowCreate: true,
        beforeCreateDispatch: async () => undefined
      })
    ).rejects.toMatchObject({ code: "forbidden" });

    const transport = vi.fn(async () => json([]));
    const markerFailure = new Error("durable_marker_failed");
    const notDispatched = new PersonalBmwCarDataProvider("synthetic-client", transport);
    await expect(
      notDispatched.getOrCreateContainer("token", {
        name: "MBoard",
        descriptors: ["vehicle.vehicle.travelledDistance"],
        allowCreate: true,
        beforeCreateDispatch: async () => {
          throw markerFailure;
        }
      })
    ).rejects.toBe(markerFailure);
    expect(transport).toHaveBeenCalledOnce();
  });

  it("records REST receipt time when the response arrives", async () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date("2026-11-26T10:00:00Z"));
      const provider = new PersonalBmwCarDataProvider("synthetic-client", async () => {
        vi.setSystemTime(new Date("2026-11-26T10:00:05Z"));
        return json({
          messageTimestamp: "2026-11-26T10:00:04Z",
          telematicData: {
            "vehicle.vehicle.travelledDistance": {
              timestamp: "2026-11-26T10:00:03Z",
              unit: "km",
              value: 64_000
            }
          }
        });
      });
      const snapshot = await provider.getSnapshot("token", "WBADUMMY000000001", "container");
      expect(snapshot.receivedAt.toISOString()).toBe("2026-11-26T10:00:05.000Z");
    } finally {
      vi.useRealTimers();
    }
  });

  it.each([
    [400, "request_rejected"],
    [401, "unauthorized"],
    [403, "forbidden"],
    [503, "provider_unavailable"]
  ])("maps REST HTTP %i to %s", async (status, code) => {
    const provider = new PersonalBmwCarDataProvider("synthetic-client", async () =>
      json({ error: "synthetic" }, status)
    );
    await expect(
      provider.getSnapshot("synthetic-access", "WBADUMMY000000001", "synthetic-container")
    ).rejects.toMatchObject({ code });
  });

  it("reuses a compatible active container and filters non-primary mappings", async () => {
    const transport = vi.fn(async (url: string) =>
      url.endsWith("/mappings")
        ? json([
            { vin: "WBADUMMY000000001", mappingType: "PRIMARY" },
            { vin: "WBADUMMY000000002", mappingType: "SECONDARY" }
          ])
        : json([
            {
              id: "compatible",
              name: "Existing",
              state: "ACTIVE",
              technicalDescriptors: ["vehicle.vehicle.travelledDistance"]
            }
          ])
    );
    const provider = new PersonalBmwCarDataProvider("synthetic-client", transport);
    expect(await provider.listVehicleMappings("token")).toHaveLength(1);
    expect(
      await provider.getOrCreateContainer("token", {
        name: "MBoard",
        descriptors: ["vehicle.vehicle.travelledDistance"],
        allowCreate: false
      })
    ).toMatchObject({ id: "compatible" });
    expect(transport).toHaveBeenCalledTimes(2);
  });
});

describe("deterministic mock BMW provider", () => {
  it("is repeatable and rejects an unrelated VIN", async () => {
    const provider = new DeterministicMockBmwProvider();
    const mapping = (await provider.listVehicleMappings())[0]!;
    expect(await provider.getSnapshot("", mapping.vin)).toEqual(
      await provider.getSnapshot("", mapping.vin)
    );
    await expect(provider.getSnapshot("", "WBADUMMY000000009")).rejects.toMatchObject({
      code: "forbidden"
    });
  });
});
