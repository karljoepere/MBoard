import { describe, expect, it, vi } from "vitest";

import {
  BmwProviderError,
  DeterministicMockBmwProvider,
  PersonalBmwCarDataProvider,
  createPkce,
  retryAfterSeconds
} from "./bmw-provider";

function json(body: unknown, status = 200, headers?: Record<string, string>): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", ...headers }
  });
}

function containerSummary(containerId: string, state: "ACTIVE" | "DELETED" = "ACTIVE") {
  return {
    containerId,
    name: `Synthetic ${containerId}`,
    purpose: "Synthetic test",
    state,
    created: "2026-11-26T09:00:00.000Z"
  };
}

function containerDetails(
  containerId: string,
  technicalDescriptors: readonly string[],
  state: "ACTIVE" | "DELETED" = "ACTIVE"
) {
  return { ...containerSummary(containerId, state), technicalDescriptors };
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

  const poll = (transport: () => Promise<Response>) =>
    new PersonalBmwCarDataProvider("synthetic-client", transport).pollDeviceAuthorization(
      {
        deviceCode: "device",
        codeVerifier: "verifier",
        expiresAt: new Date("2026-11-26T10:10:00Z")
      },
      new Date("2026-11-26T10:00:00Z")
    );
  const refresh = (transport: () => Promise<Response>) =>
    new PersonalBmwCarDataProvider("synthetic-client", transport).refreshTokens("synthetic");
  const lost = async (): Promise<Response> => {
    throw new TypeError("fetch failed");
  };

  it.each([
    ["a 503", async () => new Response("<html>", { status: 503 })],
    ["a 500 with an error word", async () => json({ error: "access_denied" }, 500)],
    ["a lost connection", lost]
  ])("keeps a device sign-in pending after %s", async (_name, transport) => {
    await expect(poll(transport)).resolves.toEqual({
      pending: true,
      slowDownSeconds: 0,
      unanswered: true
    });
  });

  it("asks less often after a 429 while polling", async () => {
    await expect(poll(async () => json({}, 429))).resolves.toEqual({
      pending: true,
      slowDownSeconds: 5,
      unanswered: true
    });
  });

  it.each([
    [400, { error: "invalid_grant" }],
    [400, "not json"],
    [401, {}],
    [403, { error: "invalid_grant" }]
  ])("reads a refresh answered %i as BMW's refusal of the token", async (status, body) => {
    await expect(refresh(async () => json(body, status))).rejects.toMatchObject({
      code: "invalid_grant"
    });
  });

  it.each([
    ["DNS or connection trouble", lost, "provider_unavailable"],
    ["a 503", async () => json({ error: "invalid_grant" }, 503), "provider_unavailable"],
    ["a 429", async () => json({ error: "invalid_grant" }, 429), "rate_limited"],
    ["a 403", async () => json({}, 403), "forbidden"],
    ["an unreadable answer", async () => new Response("<html>"), "invalid_response"]
  ])("doesn't read a refresh that met %s as a refusal", async (_name, transport, code) => {
    await expect(refresh(transport)).rejects.toMatchObject({ code });
  });

  it("caps every Retry-After at one day", async () => {
    const now = Date.parse("2026-11-26T10:00:00Z");
    expect(retryAfterSeconds(null, now)).toBeUndefined();
    expect(retryAfterSeconds("soon", now)).toBeUndefined();
    expect(retryAfterSeconds("30", now)).toBe(30);
    expect(retryAfterSeconds("99999999", now)).toBe(86_400);
    expect(retryAfterSeconds("Thu, 26 Nov 2026 10:02:00 GMT", now)).toBe(120);
    expect(retryAfterSeconds("Thu, 26 Nov 2026 09:00:00 GMT", now)).toBe(0);
    expect(retryAfterSeconds("Sat, 26 Dec 2026 10:00:00 GMT", now)).toBe(86_400);
    await expect(
      refresh(async () => json({}, 503, { "retry-after": "999999" }))
    ).rejects.toMatchObject({ code: "provider_unavailable", retryAfterSeconds: 86_400 });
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

    const noContainers = new PersonalBmwCarDataProvider("synthetic-client", async () =>
      json({ containers: [] })
    );
    await expect(
      noContainers.getOrCreateContainer("token", {
        name: "MBoard",
        descriptors: ["vehicle.vehicle.travelledDistance"],
        allowCreate: false
      })
    ).rejects.toMatchObject({
      code: "container_required",
      containerDiagnostics: {
        containerCount: 0,
        activeContainerCount: 0,
        deletedContainerCount: 0,
        minimumMissingDescriptorCount: 1,
        missingAllowlistedDescriptors: ["vehicle.vehicle.travelledDistance"]
      }
    });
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
        init.method === "POST" ? postResult() : json({ containers: [] })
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
      init.method === "POST" ? json({}, 403) : json({ containers: [] })
    );
    await expect(
      rejected.getOrCreateContainer("token", {
        name: "MBoard",
        descriptors: ["vehicle.vehicle.travelledDistance"],
        allowCreate: true,
        beforeCreateDispatch: async () => undefined
      })
    ).rejects.toMatchObject({ code: "forbidden" });

    const transport = vi.fn(async () => json({ containers: [] }));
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
    const transport = vi.fn(async (url: string, _init: RequestInit) => {
      void _init;
      if (url.endsWith("/mappings"))
        return json([
          { vin: "WBADUMMY000000001", mappingType: "PRIMARY" },
          { vin: "WBADUMMY000000002", mappingType: "SECONDARY" }
        ]);
      if (url.endsWith("/customers/containers"))
        return json({ containers: [containerSummary("compatible")] });
      if (url.endsWith("/customers/containers/compatible"))
        return json(containerDetails("compatible", ["vehicle.vehicle.travelledDistance"]));
      throw new Error("unexpected synthetic URL");
    });
    const reserveBudget = vi.fn(async () => undefined);
    const provider = new PersonalBmwCarDataProvider("synthetic-client", transport, reserveBudget);
    expect(await provider.listVehicleMappings("token")).toHaveLength(1);
    expect(
      await provider.getOrCreateContainer("token", {
        name: "MBoard",
        descriptors: ["vehicle.vehicle.travelledDistance"],
        allowCreate: false
      })
    ).toMatchObject({ id: "compatible" });
    expect(transport).toHaveBeenCalledTimes(3);
    expect(reserveBudget).toHaveBeenCalledTimes(3);
    expect(transport.mock.calls.some(([, init]) => init.method === "POST")).toBe(false);
  });

  it("reports genuine incompatibility only after documented active details are inspected", async () => {
    const transport = vi.fn(async (url: string, _init: RequestInit) => {
      void _init;
      if (url.endsWith("/customers/containers"))
        return json({
          containers: [
            containerSummary("active-incomplete"),
            containerSummary("deleted-compatible", "DELETED")
          ]
        });
      if (url.endsWith("/customers/containers/active-incomplete"))
        return json(containerDetails("active-incomplete", ["vehicle.vehicle.travelledDistance"]));
      throw new Error("unexpected synthetic URL");
    });
    const inspected = vi.fn();
    const provider = new PersonalBmwCarDataProvider("synthetic-client", transport);
    await expect(
      provider.getOrCreateContainer("token", {
        name: "MBoard",
        descriptors: [
          "vehicle.vehicle.travelledDistance",
          "vehicle.drivetrain.fuelSystem.remainingFuel"
        ],
        allowCreate: false,
        onInspectionComplete: inspected
      })
    ).rejects.toMatchObject({
      code: "container_required",
      containerDiagnostics: {
        containerCount: 2,
        activeContainerCount: 1,
        deletedContainerCount: 1,
        minimumMissingDescriptorCount: 1,
        missingAllowlistedDescriptors: ["vehicle.drivetrain.fuelSystem.remainingFuel"]
      }
    });
    expect(inspected).toHaveBeenCalledOnce();
    expect(transport).toHaveBeenCalledTimes(2);
    expect(transport.mock.calls.some(([, init]) => init.method === "POST")).toBe(false);
  });

  it.each([
    [
      "malformed details",
      () => json({ ...containerSummary("candidate"), technicalDescriptors: null }),
      "invalid_response"
    ],
    ["identity mismatch", () => json(containerDetails("different", [])), "invalid_response"],
    [
      "state mismatch",
      () => json(containerDetails("candidate", [], "DELETED")),
      "invalid_response"
    ],
    ["failed detail request", () => json({}, 503), "provider_unavailable"]
  ])("blocks creation on %s", async (_label, detailResponse, code) => {
    const transport = vi.fn(async (url: string, init: RequestInit) => {
      if (url.endsWith("/customers/containers"))
        return json({ containers: [containerSummary("candidate")] });
      if (url.endsWith("/customers/containers/candidate")) return detailResponse();
      if (init.method === "POST") throw new Error("POST must not be dispatched");
      throw new Error("unexpected synthetic URL");
    });
    const marked = vi.fn(async () => undefined);
    const inspected = vi.fn();
    const provider = new PersonalBmwCarDataProvider("synthetic-client", transport);
    await expect(
      provider.getOrCreateContainer("token", {
        name: "MBoard",
        descriptors: ["vehicle.vehicle.travelledDistance"],
        allowCreate: true,
        beforeCreateDispatch: marked,
        onInspectionComplete: inspected
      })
    ).rejects.toMatchObject({ code });
    expect(marked).not.toHaveBeenCalled();
    expect(inspected).not.toHaveBeenCalled();
    expect(transport.mock.calls.some(([, init]) => init.method === "POST")).toBe(false);
  });

  it("counts detail inspection against the durable budget and blocks POST on exhaustion", async () => {
    const transport = vi.fn(async (url: string, init: RequestInit) => {
      if (url.endsWith("/customers/containers"))
        return json({ containers: [containerSummary("candidate")] });
      if (init.method === "POST") throw new Error("POST must not be dispatched");
      throw new Error("detail transport must not run after budget rejection");
    });
    const reserveBudget = vi.fn(async () => {
      if (reserveBudget.mock.calls.length === 2)
        throw new BmwProviderError("local_quota_exhausted", "synthetic quota");
    });
    const marked = vi.fn(async () => undefined);
    const inspected = vi.fn();
    const provider = new PersonalBmwCarDataProvider("synthetic-client", transport, reserveBudget);
    await expect(
      provider.getOrCreateContainer("token", {
        name: "MBoard",
        descriptors: ["vehicle.vehicle.travelledDistance"],
        allowCreate: true,
        beforeCreateDispatch: marked,
        onInspectionComplete: inspected
      })
    ).rejects.toMatchObject({ code: "local_quota_exhausted" });
    expect(reserveBudget).toHaveBeenCalledTimes(2);
    expect(transport).toHaveBeenCalledOnce();
    expect(marked).not.toHaveBeenCalled();
    expect(inspected).not.toHaveBeenCalled();
  });

  it("creates only after a complete inspection and validates the documented creation details", async () => {
    const transport = vi.fn(async (url: string, init: RequestInit) => {
      if (url.endsWith("/customers/containers") && init.method !== "POST")
        return json({ containers: [] });
      if (url.endsWith("/customers/containers") && init.method === "POST")
        return json(containerDetails("created", ["vehicle.vehicle.travelledDistance"]), 201);
      throw new Error("unexpected synthetic URL");
    });
    const marked = vi.fn(async () => undefined);
    const inspected = vi.fn();
    const provider = new PersonalBmwCarDataProvider("synthetic-client", transport);
    await expect(
      provider.getOrCreateContainer("token", {
        name: "MBoard",
        descriptors: ["vehicle.vehicle.travelledDistance"],
        allowCreate: true,
        beforeCreateDispatch: marked,
        onInspectionComplete: inspected
      })
    ).resolves.toMatchObject({
      id: "created",
      state: "ACTIVE",
      descriptors: ["vehicle.vehicle.travelledDistance"]
    });
    expect(inspected).toHaveBeenCalledOnce();
    expect(marked).toHaveBeenCalledOnce();
    expect(transport.mock.calls.filter(([, init]) => init.method === "POST")).toHaveLength(1);
  });

  it("rejects legacy list arrays and undocumented container states", async () => {
    for (const list of [
      [containerSummary("legacy")],
      { containers: [{ ...containerSummary("unknown"), state: "INACTIVE" }] }
    ]) {
      const provider = new PersonalBmwCarDataProvider("synthetic-client", async () => json(list));
      await expect(
        provider.getOrCreateContainer("token", {
          name: "MBoard",
          descriptors: ["vehicle.vehicle.travelledDistance"],
          allowCreate: true
        })
      ).rejects.toMatchObject({ code: "invalid_response" });
    }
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
