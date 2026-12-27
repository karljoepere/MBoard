import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";

import type { IClientOptions, MqttClient } from "mqtt";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { startLocalMqttBroker, type LocalMqttBroker } from "../test/local-mqtt-broker";
import {
  BMW_MQTT_POLICY,
  BmwMqttStream,
  BmwStreamIdentityError,
  BmwStreamRefusedError,
  isPermanentMqttAuthenticationError,
  nextBmwReconnectDelay,
  type BmwMqttEnvelope,
  type BmwSkippedMessage
} from "./bmw-mqtt";

class FakeClient extends EventEmitter {
  grantedQos: 0 | 128 = 0;
  readonly stream = new PassThrough();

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
    expect(
      isPermanentMqttAuthenticationError(
        Object.assign(new Error("refused"), { code: "ECONNREFUSED" })
      )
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
    await expect(started).rejects.toThrow(/subscription was refused/i);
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

  it("skips and counts what it can't use, and ends only for another car's message", async () => {
    const client = new FakeClient();
    const errors: Error[] = [];
    const envelopes: BmwMqttEnvelope[] = [];
    const skipped: BmwSkippedMessage[] = [];
    const stream = new BmwMqttStream(() => client as never);
    const started = stream.start({
      username: "synthetic-account",
      idToken: "synthetic-id-token",
      vin: "WBADUMMY000000001",
      onEnvelope: async (envelope) => {
        envelopes.push(envelope);
      },
      onSkipped: (message) => skipped.push(message),
      onError: (error) => errors.push(error)
    });
    client.emit("connect");
    await started;
    const send = (message: unknown) =>
      client.emit(
        "message",
        "synthetic-account/WBADUMMY000000001",
        Buffer.from(typeof message === "string" ? message : JSON.stringify(message))
      );
    const own = { vin: "WBADUMMY000000001", topic: "WBADUMMY000000001" };
    const odometer = { timestamp: "2026-11-26T10:00:00Z", unit: "km", value: 64_000 };
    const position = { timestamp: "2026-11-26T10:00:00Z", unit: "degrees", value: 59 };
    // Skipped whole.
    send("{not json");
    send([]);
    send({ data: { "vehicle.vehicle.travelledDistance": odometer } });
    send({ ...own, data: [{ name: "vehicle.vehicle.travelledDistance", ...odometer }] });
    send({ ...own, data: { "vehicle.location.latitude": position } });
    send({ ...own, data: { "vehicle.vehicle.travelledDistance": { value: 1 } } });
    send("x".repeat(BMW_MQTT_POLICY.maximumMessageBytes + 1));
    // One malformed and one unsupported entry are set aside; the odometer is kept.
    send({
      ...own,
      data: {
        "vehicle.location.latitude": position,
        "vehicle.drivetrain.fuelSystem.remainingFuel": { ...odometer, value: "3\u00001" },
        "vehicle.vehicle.travelledDistance": odometer
      }
    });
    await allowQueuedMessagesToRun();
    expect(errors).toEqual([]);
    expect(skipped).toEqual([
      { reason: "malformed", unsupportedEntries: 0, malformedEntries: 0 },
      { reason: "malformed", unsupportedEntries: 0, malformedEntries: 0 },
      { reason: "malformed", unsupportedEntries: 0, malformedEntries: 0 },
      { reason: "malformed", unsupportedEntries: 0, malformedEntries: 0 },
      { reason: "unsupported", unsupportedEntries: 1, malformedEntries: 0 },
      { reason: "malformed", unsupportedEntries: 0, malformedEntries: 1 },
      { reason: "too_large", unsupportedEntries: 0, malformedEntries: 0 }
    ]);
    expect(envelopes).toHaveLength(1);
    expect(envelopes[0]).toMatchObject({
      unsupportedEntries: 1,
      malformedEntries: 1,
      measurements: [{ descriptor: "vehicle.vehicle.travelledDistance", value: 64_000 }]
    });

    send({
      ...own,
      topic: "WBADUMMY000000002",
      data: { "vehicle.vehicle.travelledDistance": odometer }
    });
    send({
      ...own,
      vin: "WBADUMMY000000002",
      data: { "vehicle.vehicle.travelledDistance": odometer }
    });
    client.emit("message", "synthetic-account/WBADUMMY000000002", Buffer.from("{}"));
    await allowQueuedMessagesToRun();
    await stream.stop();
    expect(errors).toHaveLength(3);
    for (const error of errors) {
      expect(error).toBeInstanceOf(BmwStreamIdentityError);
      expect(error.message).not.toContain("WBADUMMY");
    }
    expect(envelopes).toHaveLength(1);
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
      expect(client.endCalls).toBe(1);
      expect(client.stream.closed).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });
});

/** The errors of the real library, produced by a real (local) broker. */
describe("BMW MQTT stream against a local broker", () => {
  let broker: LocalMqttBroker;
  const start = (
    stream: BmwMqttStream,
    onError: (error: Error) => void = () => undefined,
    signal?: AbortSignal
  ) =>
    stream.start({
      username: "synthetic-account",
      idToken: "synthetic-id-token",
      vin: "WBADUMMY000000001",
      onEnvelope: async () => undefined,
      onError,
      ...(signal ? { signal } : {})
    });

  beforeEach(async () => {
    broker = await startLocalMqttBroker();
  });
  afterEach(() => broker.close());

  it("logs in with the token, limits the packet size and subscribes to the car's topic", async () => {
    const stream = new BmwMqttStream(broker.connectFactory);
    await start(stream);
    expect(broker.logins).toMatchObject([
      {
        username: "synthetic-account",
        password: "synthetic-id-token",
        maximumPacketSize: BMW_MQTT_POLICY.maximumPacketBytes
      }
    ]);
    expect(broker.subscriptions).toEqual(["synthetic-account/WBADUMMY000000001"]);
    await stream.stop();
  });

  it.each([0x86, 0x87])("recognises a refused login (reason code %i)", async (reasonCode) => {
    broker.loginAnswers.push(reasonCode);
    const refused = await start(new BmwMqttStream(broker.connectFactory)).catch(
      (error: unknown) => error
    );
    expect(refused).toBeInstanceOf(BmwStreamRefusedError);
    expect(refused).toMatchObject({ refused: "login", mqttReasonCode: reasonCode });
  });

  it.each([0x80, 0x87, 0x8f])(
    "recognises a refused subscription (reason code %i)",
    async (reasonCode) => {
      broker.subscriptionAnswers.push(reasonCode);
      const refused = await start(new BmwMqttStream(broker.connectFactory)).catch(
        (error: unknown) => error
      );
      expect(refused).toBeInstanceOf(BmwStreamRefusedError);
      expect(refused).toMatchObject({ refused: "subscription", mqttReasonCode: reasonCode });
    }
  );

  it("treats a busy broker and a dropped connection as ordinary failures", async () => {
    broker.loginAnswers.push(0x88);
    const busy = await start(new BmwMqttStream(broker.connectFactory)).catch(
      (error: unknown) => error
    );
    expect(busy).toBeInstanceOf(Error);
    expect(busy).not.toBeInstanceOf(BmwStreamRefusedError);

    const errors: Error[] = [];
    const stream = new BmwMqttStream(broker.connectFactory);
    await start(stream, (error) => errors.push(error));
    broker.drop();
    await vi.waitFor(() => expect(errors.length).toBeGreaterThan(0));
    expect(errors.some((error) => error instanceof BmwStreamRefusedError)).toBe(false);
    await stream.stop();
  });

  describe("stop() resolves only when the client's socket is closed", () => {
    let client: MqttClient;
    const connectFactory = (url: string, options: IClientOptions) =>
      (client = broker.connectFactory(url, options));

    it("after a subscription that worked", async () => {
      const stream = new BmwMqttStream(connectFactory);
      await start(stream);
      expect(client.stream.closed).toBe(false);
      await stream.stop();
      expect(client.stream.closed).toBe(true);
    });

    it("when the login was never answered", async () => {
      broker.ignoreLogins = true;
      const abort = new AbortController();
      const started = start(new BmwMqttStream(connectFactory), undefined, abort.signal);
      await vi.waitFor(() => expect(broker.logins).toHaveLength(1));
      expect(client.stream.closed).toBe(false);
      abort.abort();
      await expect(started).rejects.toThrow(/cancelled/i);
      expect(client.stream.closed).toBe(true);
      await vi.waitFor(() => expect(broker.openConnections()).toBe(0));
    });

    it("when the broker never closes its side", async () => {
      broker.keepOpen = true;
      const stream = new BmwMqttStream(connectFactory);
      await start(stream);
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
      try {
        const stopped = stream.stop();
        await vi.advanceTimersByTimeAsync(BMW_MQTT_POLICY.shutdownTimeoutMs - 1);
        expect(client.stream.closed).toBe(false);
        await vi.advanceTimersByTimeAsync(1);
        await stopped;
        expect(client.stream.closed).toBe(true);
      } finally {
        vi.useRealTimers();
      }
    });
  });
});
