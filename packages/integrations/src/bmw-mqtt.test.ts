import { EventEmitter } from "node:events";

import { describe, expect, it, vi } from "vitest";

import {
  BmwMqttStream,
  isPermanentMqttAuthenticationError,
  nextBmwReconnectDelay
} from "./bmw-mqtt";

class FakeClient extends EventEmitter {
  grantedQos: 0 | 128 = 0;

  subscribe(
    _topic: string,
    _options: object,
    callback: (error: Error | null, granted?: Array<{ qos: 0 | 128 }>) => void
  ) {
    callback(null, [{ qos: this.grantedQos }]);
    return this;
  }

  end(_force: boolean, _options: object, callback: () => void) {
    callback();
    return this;
  }
}

class HangingShutdownClient extends FakeClient {
  endCalls = 0;

  override end(force: boolean, options: object, callback: () => void) {
    void force;
    void options;
    void callback;
    this.endCalls += 1;
    return this;
  }
}

const allowQueuedMessagesToRun = () => new Promise<void>((resolve) => setImmediate(resolve));

describe("BMW MQTT stream", () => {
  it("uses bounded jittered reconnect delays", () => {
    expect(nextBmwReconnectDelay(0, () => 0)).toBe(65_000);
    expect(nextBmwReconnectDelay(0, () => 0.5)).toBe(71_500);
    expect(nextBmwReconnectDelay(20, () => 0.5)).toBe(900_000);
  });

  it("classifies only permanent MQTT authentication reason codes", () => {
    expect(
      isPermanentMqttAuthenticationError(Object.assign(new Error("denied"), { reasonCode: 0x86 }))
    ).toBe(true);
    expect(
      isPermanentMqttAuthenticationError(
        Object.assign(new Error("forbidden"), { reasonCode: 0x87 })
      )
    ).toBe(true);
    expect(
      isPermanentMqttAuthenticationError(Object.assign(new Error("offline"), { reasonCode: 0x88 }))
    ).toBe(false);
  });

  it("reports broker lifecycle failures and removes listeners on stop", async () => {
    const client = new FakeClient();
    const errors: Error[] = [];
    const stream = new BmwMqttStream(() => client as never);
    const started = stream.start({
      username: "synthetic-account",
      idToken: "synthetic-id-token",
      vin: "WBADUMMY000000001",
      onEnvelope: vi.fn(),
      onError: (error) => errors.push(error)
    });
    client.emit("connect");
    await started;
    client.emit("offline");
    expect(errors[0]?.message).toMatch(/offline/i);
    await stream.stop();
    expect(client.listenerCount("message")).toBe(0);
    expect(client.listenerCount("close")).toBe(0);
  });

  it("does not substitute an envelope timestamp for a missing measurement timestamp", async () => {
    const client = new FakeClient();
    const envelopes: Array<{ measurements: readonly unknown[] }> = [];
    const stream = new BmwMqttStream(() => client as never);
    const started = stream.start({
      username: "synthetic-account",
      idToken: "synthetic-id-token",
      vin: "WBADUMMY000000001",
      onEnvelope: async (envelope) => {
        envelopes.push(envelope);
      },
      onError: vi.fn()
    });
    client.emit("connect");
    await started;
    client.emit(
      "message",
      "synthetic-account/WBADUMMY000000001",
      Buffer.from(
        JSON.stringify({
          vin: "WBADUMMY000000001",
          topic: "WBADUMMY000000001",
          timestamp: "2026-11-26T10:00:00Z",
          data: {
            "vehicle.vehicle.travelledDistance": {
              timestamp: null,
              unit: "km",
              value: null
            }
          }
        })
      )
    );
    await allowQueuedMessagesToRun();
    await stream.stop();
    expect(envelopes[0]?.measurements).toMatchObject([
      { measuredAt: null, providerEnvelopeAt: "2026-11-26T10:00:00Z", value: null }
    ]);
  });

  it("captures MQTT arrival time before queued processing", async () => {
    vi.useFakeTimers();
    try {
      const client = new FakeClient();
      const arrivals: string[] = [];
      let releaseFirst!: () => void;
      const firstBlocked = new Promise<void>((resolve) => {
        releaseFirst = resolve;
      });
      let resolveSecond!: () => void;
      const secondProcessed = new Promise<void>((resolve) => {
        resolveSecond = resolve;
      });
      const stream = new BmwMqttStream(() => client as never);
      const started = stream.start({
        username: "synthetic-account",
        idToken: "synthetic-id-token",
        vin: "WBADUMMY000000001",
        onEnvelope: async (envelope) => {
          arrivals.push(envelope.receivedAt.toISOString());
          if (arrivals.length === 1) await firstBlocked;
          if (arrivals.length === 2) resolveSecond();
        },
        onError: vi.fn()
      });
      client.emit("connect");
      await started;
      const payload = Buffer.from(
        JSON.stringify({
          vin: "WBADUMMY000000001",
          topic: "WBADUMMY000000001",
          data: {
            "vehicle.vehicle.travelledDistance": {
              timestamp: "2026-11-26T10:00:00Z",
              unit: "km",
              value: 64_000
            }
          }
        })
      );
      vi.setSystemTime(new Date("2026-11-26T10:00:01Z"));
      client.emit("message", "synthetic-account/WBADUMMY000000001", payload);
      await Promise.resolve();
      vi.setSystemTime(new Date("2026-11-26T10:00:02Z"));
      client.emit("message", "synthetic-account/WBADUMMY000000001", payload);
      vi.setSystemTime(new Date("2026-11-26T10:00:10Z"));
      releaseFirst();
      await secondProcessed;
      await stream.stop();
      expect(arrivals).toEqual(["2026-11-26T10:00:01.000Z", "2026-11-26T10:00:02.000Z"]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("validates subscription acknowledgement, topic, and envelope VIN", async () => {
    const client = new FakeClient();
    const envelopes: unknown[] = [];
    const errors: Error[] = [];
    const stream = new BmwMqttStream(() => client as never);
    const started = stream.start({
      username: "synthetic-account",
      idToken: "synthetic-id-token",
      vin: "WBADUMMY000000001",
      onEnvelope: async (value) => {
        envelopes.push(value);
      },
      onError: (error) => errors.push(error)
    });
    client.emit("connect");
    await started;
    client.emit(
      "message",
      "synthetic-account/WBADUMMY000000001",
      Buffer.from(
        JSON.stringify({
          vin: "WBADUMMY000000001",
          entityId: "SYNTHETIC_ENTITY_ID",
          topic: "WBADUMMY000000001",
          timestamp: "2026-11-26T10:00:00Z",
          data: {
            "vehicle.vehicle.travelledDistance": {
              timestamp: "2026-11-26T10:00:00Z",
              unit: "km",
              value: 64000
            }
          }
        })
      )
    );
    await allowQueuedMessagesToRun();
    await stream.stop();
    expect(envelopes).toHaveLength(1);
    expect(errors).toEqual([]);
  });

  it("distinguishes SUBACK rejection from connection failure", async () => {
    const client = new FakeClient();
    client.grantedQos = 128;
    const stream = new BmwMqttStream(() => client as never);
    const started = stream.start({
      username: "synthetic-account",
      idToken: "synthetic-id-token",
      vin: "WBADUMMY000000001",
      onEnvelope: vi.fn(),
      onError: vi.fn()
    });
    client.emit("connect");
    await expect(started).rejects.toThrow(/subscription was rejected/i);
  });

  it("cancels startup and reports processing failures", async () => {
    const cancelledClient = new FakeClient();
    const cancelledStream = new BmwMqttStream(() => cancelledClient as never);
    const abort = new AbortController();
    abort.abort();
    await expect(
      cancelledStream.start({
        username: "synthetic-account",
        idToken: "synthetic-id-token",
        vin: "WBADUMMY000000001",
        signal: abort.signal,
        onEnvelope: vi.fn(),
        onError: vi.fn()
      })
    ).rejects.toThrow(/cancelled/i);

    const client = new FakeClient();
    const errors: Error[] = [];
    const stream = new BmwMqttStream(() => client as never);
    const started = stream.start({
      username: "synthetic-account",
      idToken: "synthetic-id-token",
      vin: "WBADUMMY000000001",
      onEnvelope: async () => {
        throw new Error("synthetic_processing_failure");
      },
      onError: (error) => errors.push(error)
    });
    client.emit("connect");
    await started;
    client.emit(
      "message",
      "synthetic-account/WBADUMMY000000001",
      Buffer.from(
        JSON.stringify({
          vin: "WBADUMMY000000001",
          topic: "WBADUMMY000000001",
          data: {
            "vehicle.vehicle.travelledDistance": {
              timestamp: "2026-11-26T10:00:00Z",
              unit: "km",
              value: 64000
            }
          }
        })
      )
    );
    await allowQueuedMessagesToRun();
    await stream.stop();
    expect(errors.map(({ message }) => message)).toContain("synthetic_processing_failure");
  });

  it("distinguishes broker and payload topics and rejects arrays and unknown-only data", async () => {
    const client = new FakeClient();
    const errors: Error[] = [];
    const stream = new BmwMqttStream(() => client as never);
    const started = stream.start({
      username: "synthetic-account",
      idToken: "synthetic-id-token",
      vin: "WBADUMMY000000001",
      onEnvelope: vi.fn(),
      onError: (error) => errors.push(error)
    });
    client.emit("connect");
    await started;
    const brokerTopic = "synthetic-account/WBADUMMY000000001";
    client.emit(
      "message",
      brokerTopic,
      Buffer.from(
        JSON.stringify({
          vin: "WBADUMMY000000001",
          topic: "WBADUMMY000000002",
          data: {
            "vehicle.vehicle.travelledDistance": {
              timestamp: "2026-11-26T10:00:00Z",
              unit: "km",
              value: 64000
            }
          }
        })
      )
    );
    client.emit(
      "message",
      brokerTopic,
      Buffer.from(
        JSON.stringify({
          vin: "WBADUMMY000000001",
          topic: "WBADUMMY000000001",
          data: [
            {
              name: "vehicle.vehicle.travelledDistance",
              timestamp: "2026-11-26T10:00:00Z",
              unit: "km",
              value: 64000
            }
          ]
        })
      )
    );
    client.emit(
      "message",
      brokerTopic,
      Buffer.from(
        JSON.stringify({
          vin: "WBADUMMY000000001",
          topic: "WBADUMMY000000001",
          data: {
            "vehicle.location.latitude": {
              timestamp: "2026-11-26T10:00:00Z",
              unit: "degrees",
              value: 59
            }
          }
        })
      )
    );
    await allowQueuedMessagesToRun();
    await stream.stop();
    expect(errors.map(({ message }) => message)).toEqual(
      expect.arrayContaining([
        expect.stringMatching(/payload topic/i),
        expect.stringMatching(/data object/i),
        expect.stringMatching(/no supported measurements/i)
      ])
    );
  });

  it("preserves observed duplicate delivery for repository deduplication", async () => {
    // Each arrival is stamped with the clock (receivedAt); freeze it so both identical deliveries
    // carry the same arrival time and only the payload decides equality. Timers stay real.
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-11-26T12:56:12.000Z"));
    try {
      const client = new FakeClient();
      const envelopes: unknown[] = [];
      const stream = new BmwMqttStream(() => client as never);
      const started = stream.start({
        username: "synthetic-account",
        idToken: "synthetic-id-token",
        vin: "WBADUMMY000000001",
        onEnvelope: async (envelope) => {
          envelopes.push(envelope);
        },
        onError: vi.fn()
      });
      client.emit("connect");
      await started;
      const payload = Buffer.from(
        JSON.stringify({
          vin: "WBADUMMY000000001",
          topic: "WBADUMMY000000001",
          timestamp: "2026-11-26T12:56:11.489Z",
          data: {
            "vehicle.vehicle.travelledDistance": {
              timestamp: "2026-11-26T12:56:08Z",
              value: 65009,
              unit: "km"
            }
          }
        })
      );
      client.emit("message", "synthetic-account/WBADUMMY000000001", payload);
      client.emit("message", "synthetic-account/WBADUMMY000000001", payload);
      await allowQueuedMessagesToRun();
      await stream.stop();
      expect(envelopes).toHaveLength(2);
      expect(envelopes[0]).toEqual(envelopes[1]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("bounds shutdown when the transport never invokes its callback", async () => {
    vi.useFakeTimers();
    try {
      const client = new HangingShutdownClient();
      const stream = new BmwMqttStream(() => client as never);
      const started = stream.start({
        username: "synthetic-account",
        idToken: "synthetic-id-token",
        vin: "WBADUMMY000000001",
        onEnvelope: vi.fn(),
        onError: vi.fn()
      });
      client.emit("connect");
      await started;
      const stopped = stream.stop();
      await vi.advanceTimersByTimeAsync(5_001);
      await expect(stopped).resolves.toBeUndefined();
      expect(client.endCalls).toBe(2);
    } finally {
      vi.useRealTimers();
    }
  });
});
