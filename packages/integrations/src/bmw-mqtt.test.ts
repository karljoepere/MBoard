import { EventEmitter } from "node:events";

import { describe, expect, it, vi } from "vitest";

import { BmwMqttStream, nextBmwReconnectDelay } from "./bmw-mqtt";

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

describe("BMW MQTT stream", () => {
  it("uses bounded jittered reconnect delays", () => {
    expect(nextBmwReconnectDelay(0, () => 0)).toBe(65_000);
    expect(nextBmwReconnectDelay(0, () => 0.5)).toBe(71_500);
    expect(nextBmwReconnectDelay(20, () => 0.5)).toBe(900_000);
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
          timestamp: "2026-11-26T10:00:00Z",
          data: [{ name: "vehicle.vehicle.travelledDistance", unit: "km", value: 64000 }]
        })
      )
    );
    await stream.stop();
    expect(envelopes[0]?.measurements).toEqual([]);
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
          timestamp: "2026-11-26T10:00:00Z",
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
    await stream.stop();
    expect(errors.map(({ message }) => message)).toContain("synthetic_processing_failure");
  });
});
