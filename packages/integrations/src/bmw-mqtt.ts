import { connect, type IClientOptions, type MqttClient } from "mqtt";

import type { ProviderMeasurement } from "./descriptor-registry";

export const BMW_MQTT_POLICY = {
  host: "customer.streaming-cardata.bmwgroup.com",
  port: 9000,
  protocolVersion: 5,
  qos: 0,
  keepaliveSeconds: 30,
  maximumMessageBytes: 262_144,
  maximumPendingMessages: 32,
  minimumReconnectMs: 65_000,
  maximumReconnectMs: 15 * 60_000
} as const;

type MqttClientLike = Pick<MqttClient, "on" | "once" | "subscribe" | "end">;
type ConnectFactory = (url: string, options: IClientOptions) => MqttClientLike;

export type BmwMqttEnvelope = {
  vin: string;
  providerEnvelopeAt: string | null;
  measurements: readonly ProviderMeasurement[];
};

export function nextBmwReconnectDelay(attempt: number, random = Math.random): number {
  const exponent = Math.max(0, Math.min(attempt, 8));
  const base = Math.min(
    BMW_MQTT_POLICY.maximumReconnectMs,
    BMW_MQTT_POLICY.minimumReconnectMs * 2 ** exponent
  );
  return Math.round(base * (0.8 + random() * 0.4));
}

function extractEnvelope(payload: Buffer, expectedVin: string): BmwMqttEnvelope {
  if (payload.byteLength > BMW_MQTT_POLICY.maximumMessageBytes)
    throw new Error("BMW MQTT message exceeded the size limit.");
  let value: unknown;
  try {
    value = JSON.parse(payload.toString("utf8")) as unknown;
  } catch {
    throw new Error("BMW MQTT message was malformed.");
  }
  if (!value || typeof value !== "object") throw new Error("BMW MQTT envelope was invalid.");
  const record = value as Record<string, unknown>;
  const vin =
    typeof record.vin === "string"
      ? record.vin.toUpperCase()
      : typeof record.vehicleIdentificationNumber === "string"
        ? record.vehicleIdentificationNumber.toUpperCase()
        : "";
  if (vin !== expectedVin) throw new Error("BMW MQTT envelope VIN did not match the subscription.");
  const providerEnvelopeAt =
    typeof record.timestamp === "string"
      ? record.timestamp
      : typeof record.messageTimestamp === "string"
        ? record.messageTimestamp
        : null;
  const rawData = Array.isArray(record.data) ? record.data : [];
  const measurements = rawData.flatMap((item): ProviderMeasurement[] => {
    if (!item || typeof item !== "object") return [];
    const measurement = item as Record<string, unknown>;
    const descriptor =
      typeof measurement.name === "string"
        ? measurement.name
        : typeof measurement.technicalDescriptor === "string"
          ? measurement.technicalDescriptor
          : "";
    const measuredAt =
      typeof measurement.timestamp === "string" ? measurement.timestamp : providerEnvelopeAt;
    if (!descriptor || !measuredAt) return [];
    return [
      {
        descriptor,
        value: measurement.value,
        unit:
          typeof measurement.unit === "string"
            ? measurement.unit
            : measurement.unit === null
              ? null
              : undefined,
        measuredAt,
        providerEnvelopeAt
      }
    ];
  });
  return { vin, providerEnvelopeAt, measurements };
}

export class BmwMqttStream {
  private client: MqttClientLike | null = null;
  private pending = 0;
  private processing = Promise.resolve();

  constructor(private readonly connectFactory: ConnectFactory = connect) {}

  async start(input: {
    username: string;
    idToken: string;
    vin: string;
    onEnvelope: (envelope: BmwMqttEnvelope) => Promise<void>;
    onError: (error: Error) => void;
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
    client.on("message", (receivedTopic: string, payload: Buffer) => {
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
        .then(async () => input.onEnvelope(extractEnvelope(payload, vin)))
        .catch((error: unknown) =>
          input.onError(error instanceof Error ? error : new Error("BMW MQTT processing failed."))
        )
        .finally(() => {
          this.pending -= 1;
        });
    });
    client.on("error", (error: Error) => input.onError(error));
    await new Promise<void>((resolve, reject) => {
      const fail = (error: Error) => reject(error);
      client.once("error", fail);
      client.once("connect", () => {
        client.subscribe(topic, { qos: BMW_MQTT_POLICY.qos }, (error, granted) => {
          if (error) return reject(error);
          if (!granted?.[0] || granted[0].qos === 128)
            return reject(new Error("BMW MQTT subscription was rejected."));
          resolve();
        });
      });
    }).catch(async (error: unknown) => {
      await this.stop();
      throw error;
    });
  }

  async stop(): Promise<void> {
    const client = this.client;
    this.client = null;
    if (!client) return;
    await new Promise<void>((resolve, reject) =>
      client.end(false, {}, (error) => (error ? reject(error) : resolve()))
    );
    await this.processing;
  }
}
