import { connect, type IClientOptions, type MqttClient } from "mqtt";

import { supportedDescriptorAllowlist, type ProviderMeasurement } from "./descriptor-registry";

export const BMW_MQTT_POLICY = {
  host: "customer.streaming-cardata.bmwgroup.com",
  port: 9000,
  protocolVersion: 5,
  qos: 0,
  keepaliveSeconds: 30,
  maximumMessageBytes: 262_144,
  maximumPendingMessages: 32,
  connectionTimeoutMs: 10_000,
  shutdownTimeoutMs: 5_000,
  minimumReconnectMs: 65_000,
  maximumReconnectMs: 15 * 60_000
} as const;

type MqttClientLike = Pick<MqttClient, "on" | "once" | "removeListener" | "subscribe" | "end">;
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
};

export function isPermanentMqttAuthenticationError(error: Error): boolean {
  const reasonCode = (error as Error & { reasonCode?: unknown }).reasonCode;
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

export function parseBmwMqttEnvelope(
  payload: Buffer,
  expectedVin: string,
  receivedAt = new Date()
): BmwMqttEnvelope {
  if (payload.byteLength > BMW_MQTT_POLICY.maximumMessageBytes)
    throw new Error("BMW MQTT message exceeded the size limit.");
  let value: unknown;
  try {
    value = JSON.parse(payload.toString("utf8")) as unknown;
  } catch {
    throw new Error("BMW MQTT message was malformed.");
  }
  const record = asPlainRecord(value);
  if (!record) throw new Error("BMW MQTT envelope was invalid.");
  const vin =
    typeof record.vin === "string"
      ? record.vin.toUpperCase()
      : typeof record.vehicleIdentificationNumber === "string"
        ? record.vehicleIdentificationNumber.toUpperCase()
        : "";
  if (vin !== expectedVin) throw new Error("BMW MQTT envelope VIN did not match the subscription.");
  if (typeof record.topic !== "string" || record.topic.toUpperCase() !== expectedVin)
    throw new Error("BMW MQTT payload topic did not match the envelope VIN.");
  const providerEnvelopeAt =
    typeof record.timestamp === "string"
      ? record.timestamp
      : typeof record.messageTimestamp === "string"
        ? record.messageTimestamp
        : null;
  const rawData = asPlainRecord(record.data);
  if (!rawData || Object.keys(rawData).length === 0)
    throw new Error("BMW MQTT descriptor data object was missing.");
  const measurements = Object.entries(rawData).flatMap(
    ([descriptor, item]): ProviderMeasurement[] => {
      if (!supportedDescriptors.has(descriptor)) return [];
      const measurement = asPlainRecord(item);
      const allowedKeys = new Set(["value", "unit", "timestamp"]);
      if (
        !measurement ||
        Object.keys(measurement).some((key) => !allowedKeys.has(key)) ||
        !Object.hasOwn(measurement, "value") ||
        (typeof measurement.timestamp !== "string" && measurement.timestamp !== null) ||
        (typeof measurement.unit !== "string" &&
          measurement.unit !== null &&
          measurement.unit !== undefined)
      )
        throw new Error("BMW MQTT measurement entry was malformed.");
      return [
        {
          descriptor,
          value: measurement.value,
          unit: measurement.unit as string | null | undefined,
          measuredAt: measurement.timestamp,
          providerEnvelopeAt
        }
      ];
    }
  );
  if (measurements.length === 0)
    throw new Error("BMW MQTT payload contained no supported measurements.");
  return { vin, providerEnvelopeAt, receivedAt, measurements };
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
      queueQoSZero: false
    });
    this.client = client;
    this.accepting = true;
    const onMessage = (receivedTopic: string, payload: Buffer) => {
      const receivedAt = new Date();
      if (!this.accepting) return;
      if (receivedTopic !== topic) {
        input.onError(new Error("BMW MQTT message arrived on an unexpected topic."));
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
          await input.onEnvelope(parseBmwMqttEnvelope(payload, vin, receivedAt));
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
        client.removeListener("error", fail);
        client.removeListener("connect", connected);
        callback();
      };
      const fail = (error: Error) => finish(() => reject(error));
      const aborted = () => fail(new Error("BMW MQTT startup was cancelled."));
      function connected() {
        client.subscribe(topic, { qos: BMW_MQTT_POLICY.qos }, (error, granted) => {
          if (error) return fail(error);
          if (!granted?.[0] || granted[0].qos === 128)
            return fail(new Error("BMW MQTT subscription was rejected."));
          finish(resolve);
        });
      }
      const timeout = setTimeout(
        () => fail(new Error("BMW MQTT connection timed out.")),
        BMW_MQTT_POLICY.connectionTimeoutMs
      );
      if (input.signal?.aborted) return aborted();
      input.signal?.addEventListener("abort", aborted, { once: true });
      client.once("error", fail);
      client.once("connect", connected);
    }).catch(async (error: unknown) => {
      active = false;
      await this.stop();
      throw error;
    });
  }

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
      const timeout = setTimeout(() => {
        client.end(true, {}, () => undefined);
        finish();
      }, BMW_MQTT_POLICY.shutdownTimeoutMs);
      client.end(false, {}, finish);
    });
    await new Promise<void>((resolve) => {
      const timeout = setTimeout(resolve, BMW_MQTT_POLICY.shutdownTimeoutMs);
      void this.processing.finally(() => {
        clearTimeout(timeout);
        resolve();
      });
    });
  }
}
