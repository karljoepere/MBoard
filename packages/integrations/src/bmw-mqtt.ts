import { connect, type IClientOptions, type MqttClient } from "mqtt";

import { supportedDescriptorAllowlist, type ProviderMeasurement } from "./descriptor-registry";

export const BMW_MQTT_POLICY = {
  host: "customer.streaming-cardata.bmwgroup.com",
  port: 9000,
  protocolVersion: 5,
  qos: 0,
  keepaliveSeconds: 30,
  maximumMessageBytes: 262_144,
  maximumPacketBytes: 262_144 + 4_096,
  maximumPendingMessages: 32,
  connectionTimeoutMs: 10_000,
  shutdownTimeoutMs: 5_000,
  socketCloseTimeoutMs: 1_000,
  minimumReconnectMs: 65_000,
  maximumReconnectMs: 15 * 60_000
} as const;

type MqttClientLike = Pick<
  MqttClient,
  "on" | "once" | "removeListener" | "subscribe" | "end" | "stream"
>;
type ConnectFactory = (url: string, options: IClientOptions) => MqttClientLike;
const supportedDescriptors = new Set<string>(supportedDescriptorAllowlist());

function asPlainRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

export type BmwMqttEnvelope = {
  vin: string;
  providerEnvelopeAt: string | null;
  receivedAt: Date;
  measurements: readonly ProviderMeasurement[];
  /** Entries set aside: keys MBoard doesn't use, and supported keys with an unreadable entry. */
  unsupportedEntries: number;
  malformedEntries: number;
};

/** A whole message without anything to store. The reason is a fixed word, never message content. */
export type BmwSkippedMessage = {
  reason: "malformed" | "unsupported" | "too_large";
  unsupportedEntries: number;
  malformedEntries: number;
};

export type BmwParsedMessage =
  { kind: "measurements"; envelope: BmwMqttEnvelope } | ({ kind: "skipped" } & BmwSkippedMessage);

/** BMW refused the login or the subscription itself (not a lost or failed connection). */
export class BmwStreamRefusedError extends Error {
  constructor(
    readonly refused: "login" | "subscription",
    readonly mqttReasonCode: number
  ) {
    super(`BMW MQTT ${refused} was refused.`);
    this.name = "BmwStreamRefusedError";
  }
}

/** A message for another car: the only message content that ends a session. */
export class BmwStreamIdentityError extends Error {
  constructor() {
    super("BMW MQTT message did not belong to the subscribed vehicle.");
    this.name = "BmwStreamIdentityError";
  }
}

/**
 * The MQTT 5 reason code of an error from MQTT.js. Version 5 puts a refused login's reason in
 * `code` (a string there is a socket error such as `ECONNREFUSED`) and a refused subscription's in
 * the answer itself, `packet.granted`. `reasonCode` is a fallback for other releases.
 */
export function mqttReasonCode(error: unknown): number | null {
  if (!error || typeof error !== "object") return null;
  const { code, reasonCode, packet } = error as {
    code?: unknown;
    reasonCode?: unknown;
    packet?: { granted?: unknown };
  };
  if (typeof code === "number") return code;
  if (typeof reasonCode === "number") return reasonCode;
  const granted = Array.isArray(packet?.granted) ? (packet.granted as unknown[]) : [];
  const refused = granted.find((value) => typeof value === "number" && value >= 0x80);
  return typeof refused === "number" ? refused : null;
}

/** 0x86 "bad user name or password" and 0x87 "not authorized": trying again can't help. */
export function isPermanentMqttAuthenticationError(error: Error): boolean {
  const reasonCode = mqttReasonCode(error);
  return reasonCode === 0x86 || reasonCode === 0x87;
}

export function nextBmwReconnectDelay(attempt: number, random = Math.random): number {
  const exponent = Math.max(0, Math.min(attempt, 8));
  const base = Math.min(
    BMW_MQTT_POLICY.maximumReconnectMs,
    BMW_MQTT_POLICY.minimumReconnectMs * 2 ** exponent
  );
  return Math.min(BMW_MQTT_POLICY.maximumReconnectMs, Math.round(base * (1 + random() * 0.2)));
}

const MEASUREMENT_KEYS = new Set(["value", "unit", "timestamp"]);

/**
 * Reads one message tolerantly (M12f): what MBoard can't use is set aside and counted, the rest is
 * kept. Only a message that names another car (VIN or topic) throws.
 */
export function parseBmwMqttEnvelope(
  payload: Buffer,
  expectedVin: string,
  receivedAt = new Date()
): BmwParsedMessage {
  const skipped = (
    reason: BmwSkippedMessage["reason"],
    unsupportedEntries = 0,
    malformedEntries = 0
  ): BmwParsedMessage => ({ kind: "skipped", reason, unsupportedEntries, malformedEntries });
  if (payload.byteLength > BMW_MQTT_POLICY.maximumMessageBytes) return skipped("too_large");
  let value: unknown;
  try {
    value = JSON.parse(payload.toString("utf8")) as unknown;
  } catch {
    return skipped("malformed");
  }
  const record = asPlainRecord(value);
  if (!record) return skipped("malformed");
  const vin =
    typeof record.vin === "string"
      ? record.vin.toUpperCase()
      : typeof record.vehicleIdentificationNumber === "string"
        ? record.vehicleIdentificationNumber.toUpperCase()
        : null;
  const topic = typeof record.topic === "string" ? record.topic.toUpperCase() : null;
  if ((vin !== null && vin !== expectedVin) || (topic !== null && topic !== expectedVin))
    throw new BmwStreamIdentityError();
  // Without both, the message can't be tied to the car, so nothing in it is stored.
  if (vin === null || topic === null) return skipped("malformed");
  const providerEnvelopeAt =
    typeof record.timestamp === "string"
      ? record.timestamp
      : typeof record.messageTimestamp === "string"
        ? record.messageTimestamp
        : null;
  const rawData = asPlainRecord(record.data);
  if (!rawData || Object.keys(rawData).length === 0) return skipped("malformed");
  const measurements: ProviderMeasurement[] = [];
  let unsupportedEntries = 0;
  let malformedEntries = 0;
  for (const [descriptor, item] of Object.entries(rawData)) {
    if (!supportedDescriptors.has(descriptor)) {
      unsupportedEntries += 1;
      continue;
    }
    const measurement = asPlainRecord(item);
    if (
      !measurement ||
      Object.keys(measurement).some((key) => !MEASUREMENT_KEYS.has(key)) ||
      // PostgreSQL can't store a NUL character; one such entry must not stop the rest.
      JSON.stringify(measurement).includes("\\u0000") ||
      !Object.hasOwn(measurement, "value") ||
      (typeof measurement.timestamp !== "string" && measurement.timestamp !== null) ||
      (typeof measurement.unit !== "string" &&
        measurement.unit !== null &&
        measurement.unit !== undefined)
    ) {
      malformedEntries += 1;
      continue;
    }
    measurements.push({
      descriptor,
      value: measurement.value,
      unit: measurement.unit as string | null | undefined,
      measuredAt: measurement.timestamp,
      providerEnvelopeAt
    });
  }
  if (measurements.length === 0)
    return skipped(
      malformedEntries > 0 ? "malformed" : "unsupported",
      unsupportedEntries,
      malformedEntries
    );
  return {
    kind: "measurements",
    envelope: {
      vin,
      providerEnvelopeAt,
      receivedAt,
      measurements,
      unsupportedEntries,
      malformedEntries
    }
  };
}

/**
 * Closes what `end()` left open: a broker that doesn't close its side keeps the first `end()`
 * waiting, and a second, forced one does nothing meanwhile. Before the login is answered, MQTT.js
 * closes the socket itself since 5.18; older versions called back with it still open.
 */
async function closeSocket(socket: MqttClient["stream"]): Promise<void> {
  if (socket.closed) return;
  await new Promise<void>((resolve) => {
    const finish = () => {
      clearTimeout(timeout);
      socket.removeListener("close", finish);
      resolve();
    };
    const timeout = setTimeout(finish, BMW_MQTT_POLICY.socketCloseTimeoutMs);
    socket.once("close", finish);
    socket.destroy();
  });
}

export class BmwMqttStream {
  private client: MqttClientLike | null = null;
  private cleanupListeners: (() => void) | null = null;
  private pending = 0;
  private processing = Promise.resolve();
  private accepting = false;

  constructor(private readonly connectFactory: ConnectFactory = connect) {}

  async start(input: {
    username: string;
    idToken: string;
    vin: string;
    onEnvelope: (envelope: BmwMqttEnvelope) => Promise<void>;
    /** Counts only: a message that was skipped whole. */
    onSkipped?: (message: BmwSkippedMessage) => void;
    onError: (error: Error) => void;
    signal?: AbortSignal;
  }): Promise<void> {
    if (this.client) throw new Error("BMW MQTT stream is already active.");
    const vin = input.vin.toUpperCase();
    if (!/^[A-HJ-NPR-Z0-9]{17}$/.test(vin)) throw new Error("A valid mapped VIN is required.");
    if (!input.username || input.username.includes("/"))
      throw new Error("BMW streaming username is invalid.");
    const topic = `${input.username}/${vin}`;
    const client = this.connectFactory(`mqtts://${BMW_MQTT_POLICY.host}:${BMW_MQTT_POLICY.port}`, {
      protocolVersion: BMW_MQTT_POLICY.protocolVersion,
      username: input.username,
      password: input.idToken,
      keepalive: BMW_MQTT_POLICY.keepaliveSeconds,
      rejectUnauthorized: true,
      reconnectPeriod: 0,
      resubscribe: false,
      clean: true,
      queueQoSZero: false,
      // The broker must not send anything larger than the parser accepts (plus the topic).
      properties: { maximumPacketSize: BMW_MQTT_POLICY.maximumPacketBytes }
    });
    this.client = client;
    this.accepting = true;
    const onMessage = (receivedTopic: string, payload: Buffer) => {
      const receivedAt = new Date();
      if (!this.accepting) return;
      if (receivedTopic !== topic) {
        input.onError(new BmwStreamIdentityError());
        return;
      }
      if (this.pending >= BMW_MQTT_POLICY.maximumPendingMessages) {
        input.onError(new Error("BMW MQTT processing queue is full."));
        return;
      }
      this.pending += 1;
      this.processing = this.processing
        .then(async () => {
          if (!this.accepting) return;
          const parsed = parseBmwMqttEnvelope(payload, vin, receivedAt);
          if (parsed.kind === "measurements") await input.onEnvelope(parsed.envelope);
          else
            input.onSkipped?.({
              reason: parsed.reason,
              unsupportedEntries: parsed.unsupportedEntries,
              malformedEntries: parsed.malformedEntries
            });
        })
        .catch((error: unknown) =>
          input.onError(error instanceof Error ? error : new Error("BMW MQTT processing failed."))
        )
        .finally(() => {
          this.pending -= 1;
        });
    };
    client.on("message", onMessage);
    let active = true;
    const report = (error: Error) => {
      if (active) input.onError(error);
    };
    const onClose = () => report(new Error("BMW MQTT connection closed."));
    const onOffline = () => report(new Error("BMW MQTT connection went offline."));
    const onDisconnect = () => report(new Error("BMW MQTT broker disconnected the client."));
    client.on("error", report);
    client.on("close", onClose);
    client.on("offline", onOffline);
    client.on("disconnect", onDisconnect);
    this.cleanupListeners = () => {
      active = false;
      client.removeListener("message", onMessage);
      client.removeListener("error", report);
      client.removeListener("close", onClose);
      client.removeListener("offline", onOffline);
      client.removeListener("disconnect", onDisconnect);
    };
    await new Promise<void>((resolve, reject) => {
      let settled = false;
      const finish = (callback: () => void) => {
        if (settled) return;
        settled = true;
        clearTimeout(timeout);
        input.signal?.removeEventListener("abort", aborted);
        client.removeListener("error", failConnection);
        client.removeListener("connect", connected);
        callback();
      };
      const fail = (error: Error) => finish(() => reject(error));
      const failConnection = (error: Error) =>
        fail(
          isPermanentMqttAuthenticationError(error)
            ? new BmwStreamRefusedError("login", mqttReasonCode(error)!)
            : error
        );
      const aborted = () => fail(new Error("BMW MQTT startup was cancelled."));
      function connected() {
        client.subscribe(topic, { qos: BMW_MQTT_POLICY.qos }, (error, granted) => {
          // A refusal is a reason code of 0x80 or more; anything else is a lost connection.
          const reasonCode = mqttReasonCode(error) ?? granted?.[0]?.qos ?? null;
          if (reasonCode !== null && reasonCode >= 0x80)
            return fail(new BmwStreamRefusedError("subscription", reasonCode));
          if (error) return fail(error);
          if (!granted?.[0]) return fail(new Error("BMW MQTT subscription was not confirmed."));
          finish(resolve);
        });
      }
      const timeout = setTimeout(
        () => fail(new Error("BMW MQTT connection timed out.")),
        BMW_MQTT_POLICY.connectionTimeoutMs
      );
      if (input.signal?.aborted) return aborted();
      input.signal?.addEventListener("abort", aborted, { once: true });
      client.once("error", failConnection);
      client.once("connect", connected);
    }).catch(async (error: unknown) => {
      active = false;
      await this.stop();
      throw error;
    });
  }

  /** Resolves once the socket is closed (all waits are limited), so the 65 seconds start there. */
  async stop(): Promise<void> {
    this.accepting = false;
    const client = this.client;
    this.client = null;
    if (!client) return;
    const swallowShutdownError = () => undefined;
    client.on("error", swallowShutdownError);
    this.cleanupListeners?.();
    this.cleanupListeners = null;
    await new Promise<void>((resolve) => {
      let settled = false;
      const finish = () => {
        if (settled) return;
        settled = true;
        clearTimeout(timeout);
        resolve();
      };
      const timeout = setTimeout(finish, BMW_MQTT_POLICY.shutdownTimeoutMs);
      client.end(false, {}, finish);
    });
    await closeSocket(client.stream);
    await new Promise<void>((resolve) => {
      const timeout = setTimeout(resolve, BMW_MQTT_POLICY.shutdownTimeoutMs);
      void this.processing.finally(() => {
        clearTimeout(timeout);
        resolve();
      });
    });
  }
}
