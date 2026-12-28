import { BMW_MQTT_POLICY, BmwMqttStream } from "@mboard/integrations";
import {
  startLocalMqttBroker,
  type LocalMqttBroker
} from "@mboard/integrations/testing/mqtt-broker";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  ACCOUNT,
  HOUR,
  MINUTE,
  MemoryConnections,
  START,
  SimulatedClock,
  TOPIC,
  VIN,
  createHarness,
  target
} from "../test/bmw-harness";
import { runPersonalStreamSession } from "./bmw-stream";

/**
 * The real session, the real MQTT library and a real broker on 127.0.0.1, under a clock that jumps
 * from timer to timer: hours of a parked car take a moment.
 */
let broker: LocalMqttBroker;
let clock: SimulatedClock;

beforeEach(async () => {
  clock = new SimulatedClock();
  broker = await startLocalMqttBroker({ now: () => clock.elapsed() });
});
afterEach(() => broker.close());

function session(options: { connections?: MemoryConnections; validForMs?: number } = {}) {
  const harness = createHarness({ clock, ...options });
  const abort = new AbortController();
  let over = false;
  const done = runPersonalStreamSession(
    { ...harness.dependencies, createStream: () => new BmwMqttStream(broker.connectFactory) },
    target,
    abort.signal
  ).finally(() => {
    over = true;
  });
  const { row } = harness.connections;
  const run = (elapsed: number) =>
    clock.runTo(elapsed, { busy: () => row.streamStatus === "connecting", over: () => over });
  const subscribed = () => row.streamStatus === "subscribed" && broker.openConnections() === 1;
  /** Waits in real time, for the sockets of the local broker. */
  const until = async (condition: () => boolean) => {
    const deadline = Date.now() + 2_000;
    while (!condition()) {
      if (Date.now() > deadline) throw new Error("The expected state was not reached.");
      await new Promise((resolve) => setTimeout(resolve, 1));
    }
  };
  const drop = async () => {
    await until(subscribed);
    broker.drop();
    await until(() => row.streamStatus !== "subscribed");
  };
  const stop = async () => {
    abort.abort();
    await done;
  };
  return { ...harness, row, run, until, drop, stop, done, subscribed, isOver: () => over };
}

const gaps = (values: readonly number[]) =>
  values.slice(1).map((value, index) => value - values[index]!);
const loginTimes = () => broker.logins.map(({ at }) => at);
const message = (data: unknown, overrides: Record<string, unknown> = {}) => ({
  vin: VIN,
  topic: VIN,
  timestamp: "2026-12-27T06:00:00Z",
  data,
  ...overrides
});
const odometer = { timestamp: "2026-12-27T06:00:00Z", unit: "km", value: 64_000 };

describe("a connection that works", () => {
  it("keeps a parked car connected for 12 hours without growing gaps", async () => {
    const { connections, endpoint, run, stop, lines } = session();
    await run(12 * HOUR);
    // Hourly tokens are renewed 10 minutes ahead: a planned reconnect about every 51 minutes.
    expect(broker.logins.length).toBeGreaterThanOrEqual(13);
    expect(broker.logins.length).toBeLessThanOrEqual(16);
    expect(endpoint.requests).toHaveLength(broker.logins.length - 1);
    expect(new Set(broker.logins.map(({ password }) => password)).size).toBe(broker.logins.length);
    for (const [index, at] of connections.disconnects.entries()) {
      const gap = broker.logins[index + 1]!.at - at;
      expect(gap).toBeGreaterThanOrEqual(65_000);
      expect(gap).toBeLessThanOrEqual(80_000);
    }
    expect(lines.filter(({ event }) => event === "stream_session_failed")).toEqual([]);
    // Planned reconnects lose about a minute, so they ask for no extra snapshot.
    expect(connections.reconciles).toEqual([]);
    expect(connections.row.status).toBe("ready");
    await stop();
  }, 20_000);

  it("skips messages it can't use, stores the rest and stays connected", async () => {
    const { run, stop, ingested, until, lines, subscribed } = session();
    await run(MINUTE);
    await until(subscribed);
    broker.publish(TOPIC, "{not json");
    broker.publish(TOPIC, message({ "vehicle.location.latitude": odometer }));
    broker.publish(
      TOPIC,
      message({
        "vehicle.location.latitude": odometer,
        "vehicle.drivetrain.fuelSystem.remainingFuel": { value: 1 },
        "vehicle.vehicle.travelledDistance": odometer
      })
    );
    await until(() => ingested.length === 1);
    expect(ingested[0]!.descriptors).toEqual(["vehicle.vehicle.travelledDistance"]);
    await run(20 * MINUTE);
    expect(broker.logins).toHaveLength(1);
    broker.publish(TOPIC, message({ "vehicle.location.latitude": odometer }));
    await run(40 * MINUTE);
    // Counts only, and at most one line an hour.
    const skipped = lines.filter(({ event }) => event === "mqtt_messages_skipped");
    expect(skipped).toHaveLength(1);
    expect(JSON.stringify(lines)).not.toMatch(/latitude|64000|WBADUMMY|synthetic-account/);
    await stop();
  });

  it("ends the connection for another car's message", async () => {
    const { run, stop, until, row, ingested, subscribed } = session();
    await run(MINUTE);
    await until(subscribed);
    broker.publish(
      TOPIC,
      message({ "vehicle.vehicle.travelledDistance": odometer }, { vin: "WBADUMMY000000002" })
    );
    await until(() => row.streamStatus === "backoff");
    expect(row.lastErrorCode).toBe("stream_wrong_vehicle");
    expect(ingested).toEqual([]);
    await stop();
  });
});

describe("a connection that fails", () => {
  it("waits longer after each failure, and starts over after a stable connection", async () => {
    const { run, stop, drop } = session();
    broker.loginAnswers.push(0x88, 0x88, 0x88, 0x88);
    await run(40 * MINUTE);
    const [first, second, third, fourth] = gaps(loginTimes());
    for (const [gap, base] of [
      [first, 65],
      [second, 130],
      [third, 260],
      [fourth, 520]
    ] as const) {
      expect(gap).toBeGreaterThanOrEqual(base * 1_000);
      expect(gap).toBeLessThanOrEqual(base * 1_200 + 5_000);
    }
    expect(broker.logins).toHaveLength(5);
    // The fifth connection has lasted more than 10 minutes, so its end starts a new series.
    const droppedAt = clock.elapsed();
    expect(droppedAt - broker.logins[4]!.at).toBeGreaterThan(10 * MINUTE);
    await drop();
    await run(droppedAt + 3 * MINUTE);
    expect(broker.logins).toHaveLength(6);
    expect(broker.logins[5]!.at - droppedAt).toBeLessThanOrEqual(85_000);
    await stop();
  });

  it("asks for a snapshot after an interruption, not after a planned reconnect", async () => {
    const { run, stop, drop, connections } = session();
    await run(55 * MINUTE);
    expect(broker.logins).toHaveLength(2);
    expect(connections.reconciles).toEqual([]);
    await drop();
    await run(60 * MINUTE);
    expect(broker.logins).toHaveLength(3);
    expect(connections.reconciles).toMatchObject([{ interrupted: true }]);
    await stop();
  });

  it("never opens two connections within 65 seconds, whatever the reason", async () => {
    const { run, stop, drop, connections } = session();
    await run(MINUTE);
    await drop();
    await run(5 * MINUTE);
    broker.loginAnswers.push(0x86);
    await drop();
    await run(2 * HOUR);
    for (const [index, at] of connections.disconnects.entries())
      expect(broker.logins[index + 1]!.at - at).toBeGreaterThanOrEqual(
        BMW_MQTT_POLICY.minimumReconnectMs
      );
    await stop();
  });
});

describe("a refusal by BMW", () => {
  it.each([
    ["login", "loginAnswers", 0x86],
    ["login", "loginAnswers", 0x87],
    ["subscription", "subscriptionAnswers", 0x87]
  ] as const)(
    "tries a refused %s once more with fresh tokens, then asks for a sign-in (%s %i)",
    async (kind, answers, reasonCode) => {
      const { run, done, connections, endpoint } = session();
      broker[answers].push(reasonCode, reasonCode);
      await run(24 * HOUR);
      await done;
      // The stored tokens were still good for an hour: they were renewed only for the second try.
      expect(broker.logins).toHaveLength(2);
      expect(broker.logins[1]!.password).not.toBe(broker.logins[0]!.password);
      expect(endpoint.requests).toHaveLength(1);
      expect(connections.row).toMatchObject({
        status: "reauthorization_required",
        lastErrorCode: `stream_${kind}_refused`
      });
    }
  );

  it("goes on when the fresh tokens work", async () => {
    const { run, stop, row } = session();
    broker.loginAnswers.push(0x86);
    await run(10 * MINUTE);
    expect(broker.logins).toHaveLength(2);
    expect(row).toMatchObject({ status: "ready", streamStatus: "subscribed", lastErrorCode: null });
    // A later refusal gets its own second try.
    broker.loginAnswers.push(0x86);
    await run(70 * MINUTE);
    expect(row).toMatchObject({ status: "ready", streamStatus: "subscribed" });
    await stop();
  });

  it("waits for BMW's token endpoint before the second try instead of giving up", async () => {
    const { run, stop, row, endpoint } = session();
    broker.loginAnswers.push(0x86);
    endpoint.answers = [
      () => new Response("", { status: 503 }),
      () => new Response("", { status: 503 })
    ];
    await run(3 * MINUTE);
    expect(broker.logins).toHaveLength(1);
    expect(row).toMatchObject({ status: "ready", lastErrorCode: "token_refresh_failing" });
    await run(20 * MINUTE);
    expect(broker.logins).toHaveLength(2);
    expect(row).toMatchObject({ status: "ready", streamStatus: "subscribed" });
    await stop();
  });
});

describe("a token refresh that keeps failing", () => {
  it("runs on the current tokens until they end, then waits and comes back by itself", async () => {
    const { run, stop, row, endpoint, connections, until } = session();
    endpoint.always = () => new Response("", { status: 503 });
    await run(59 * MINUTE);
    expect(row).toMatchObject({ status: "ready", streamStatus: "subscribed" });
    expect(endpoint.requests.length).toBeGreaterThanOrEqual(3);
    expect(broker.logins).toHaveLength(1);
    await run(3 * HOUR);
    expect(broker.logins).toHaveLength(1);
    await until(() => broker.openConnections() === 0);
    expect(row).toMatchObject({
      status: "ready",
      streamStatus: "backoff",
      lastErrorCode: "token_refresh_failing"
    });
    expect(row.tokenRefreshFailingSince!.getTime() - START).toBe(50 * MINUTE);
    endpoint.always = null;
    await run(3.5 * HOUR);
    expect(broker.logins).toHaveLength(2);
    expect(row).toMatchObject({ streamStatus: "subscribed", tokenRefreshFailingSince: null });
    expect(connections.reconciles).toMatchObject([{ interrupted: true }]);
    await stop();
  });

  it("notices a new sign-in during a long pause", async () => {
    const { run, stop, row, endpoint } = session({ validForMs: MINUTE / 2 });
    endpoint.answers = [
      () => new Response("", { status: 429, headers: { "retry-after": "86400" } })
    ];
    await run(HOUR);
    expect(broker.logins).toHaveLength(0);
    Object.assign(row, { stateVersion: 2, tokenVersion: 2 });
    await run(HOUR + 3 * MINUTE);
    expect(broker.logins).toHaveLength(1);
    await stop();
  });
});

describe("a restart of the worker", () => {
  it("waits out the 65 seconds since the last connection", async () => {
    const connections = new MemoryConnections(clock);
    const first = session({ connections });
    await first.run(20 * MINUTE);
    await first.stop();
    // The client's socket is closed; the broker notices it a moment later.
    await first.until(() => broker.openConnections() === 0);
    expect(connections.row).toMatchObject({ streamStatus: "stopped", leaseOwner: null });
    expect(connections.disconnects).toEqual([20 * MINUTE]);

    clock.skip(10_000);
    const second = session({ connections });
    await second.run(30 * MINUTE);
    expect(broker.logins).toHaveLength(2);
    const gap = broker.logins[1]!.at - 20 * MINUTE;
    expect(gap).toBeGreaterThanOrEqual(65_000);
    expect(gap).toBeLessThanOrEqual(75_000);
    expect(connections.reconciles).toMatchObject([{ interrupted: true }]);
    await second.stop();
  });

  it("waits 65 seconds after its own start when the last connection's end isn't known", async () => {
    // A row last used by the release before M12f.
    const connections = new MemoryConnections(clock);
    connections.row.leaseGeneration = 12;
    const { run, stop } = session({ connections });
    await run(5 * MINUTE);
    expect(broker.logins).toHaveLength(1);
    expect(broker.logins[0]!.at).toBeGreaterThanOrEqual(65_000);
    await stop();
  });

  it("closes the connection and gives the lease back when it is stopped", async () => {
    const { run, stop, row, connections, until, subscribed } = session();
    await run(MINUTE);
    await until(subscribed);
    await stop();
    await until(() => broker.openConnections() === 0);
    expect(row).toMatchObject({ leaseOwner: null, streamStatus: "stopped", lastErrorCode: null });
    expect(connections.disconnects).toHaveLength(1);
    expect(broker.logins[0]).toMatchObject({ username: ACCOUNT });
  });

  it("ends when the connection is disconnected meanwhile", async () => {
    const { run, done, row, isOver } = session();
    await run(MINUTE);
    row.status = "disconnected";
    await run(HOUR);
    await done;
    expect(isOver()).toBe(true);
    expect(broker.logins).toHaveLength(1);
  });
});
