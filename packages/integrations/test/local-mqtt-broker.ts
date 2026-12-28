import { createServer, type AddressInfo, type Socket } from "node:net";

import { connect, type IClientOptions, type MqttClient } from "mqtt";
import mqttPacket, { type IConnectPacket, type ISubscribePacket, type Packet } from "mqtt-packet";

import { assertLocalBroker } from "./local-network";

/**
 * A small MQTT 5 broker on 127.0.0.1 for tests, inside the test process (M12f). It speaks through
 * `mqtt-packet`, the codec MQTT.js itself uses, so a refused login or subscription reaches the code
 * under test as the error the real library makes of it. It never listens on another address.
 */
export type LocalMqttBroker = {
  url: string;
  /** For `new BmwMqttStream(…)`: the real library and options, but this broker's address. */
  connectFactory: (url: string, options: IClientOptions) => MqttClient;
  /** Every login seen, in order. */
  logins: Array<{
    username: string;
    password: string;
    at: number;
    maximumPacketSize: number | null;
  }>;
  subscriptions: string[];
  openConnections: () => number;
  /** Reason codes for the next logins or subscriptions; 0 (accepted) when the list is empty. */
  loginAnswers: number[];
  subscriptionAnswers: number[];
  /** Accepts connections, but never answers a login. */
  ignoreLogins: boolean;
  /** Never closes its side of a connection, whatever the client does. */
  keepOpen: boolean;
  publish: (topic: string, payload: unknown) => void;
  /** Ends every open connection, as a lost network or a broker restart does. */
  drop: () => void;
  close: () => Promise<void>;
};

export async function startLocalMqttBroker(
  options: { now?: () => number } = {}
): Promise<LocalMqttBroker> {
  const now = options.now ?? Date.now;
  const sockets = new Set<Socket>();
  const logins: LocalMqttBroker["logins"] = [];
  const subscriptions: string[] = [];
  const loginAnswers: number[] = [];
  const subscriptionAnswers: number[] = [];
  const faults = { ignoreLogins: false, keepOpen: false };

  const server = createServer({ allowHalfOpen: true }, (socket) => {
    const end = () => {
      if (!faults.keepOpen) socket.end();
    };
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
    socket.on("end", end);
    socket.on("error", () => undefined);
    const parser = mqttPacket.parser({ protocolVersion: 5 });
    const send = (packet: Packet) =>
      socket.write(mqttPacket.generate(packet, { protocolVersion: 5 }));
    parser.on("error", () => socket.destroy());
    parser.on("packet", (packet: Packet) => {
      if (packet.cmd === "connect") {
        const login = packet as IConnectPacket;
        logins.push({
          username: login.username ?? "",
          password: login.password?.toString() ?? "",
          at: now(),
          maximumPacketSize: login.properties?.maximumPacketSize ?? null
        });
        if (faults.ignoreLogins) return;
        const reasonCode = loginAnswers.shift() ?? 0;
        send({ cmd: "connack", sessionPresent: false, reasonCode });
        if (reasonCode !== 0) end();
      } else if (packet.cmd === "subscribe") {
        const { messageId, subscriptions: requested } = packet as ISubscribePacket;
        subscriptions.push(...requested.map(({ topic }) => topic));
        const reasonCode = subscriptionAnswers.shift() ?? 0;
        send({ cmd: "suback", messageId: messageId!, granted: [reasonCode as 0] });
      } else if (packet.cmd === "pingreq") send({ cmd: "pingresp" });
      else if (packet.cmd === "disconnect") end();
    });
    socket.on("data", (data) => parser.parse(data));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const url = assertLocalBroker(`mqtt://127.0.0.1:${(server.address() as AddressInfo).port}`);

  return Object.assign(faults, {
    url,
    connectFactory: (_url: string, clientOptions: IClientOptions) =>
      connect(assertLocalBroker(url), clientOptions),
    logins,
    subscriptions,
    openConnections: () => sockets.size,
    loginAnswers,
    subscriptionAnswers,
    publish: (topic: string, payload: unknown) => {
      const packet = mqttPacket.generate(
        {
          cmd: "publish",
          topic,
          payload:
            typeof payload === "string" || Buffer.isBuffer(payload)
              ? payload
              : JSON.stringify(payload),
          qos: 0,
          dup: false,
          retain: false
        },
        { protocolVersion: 5 }
      );
      for (const socket of sockets) socket.write(packet);
    },
    drop: () => {
      for (const socket of sockets) socket.destroy();
    },
    close: async () => {
      for (const socket of sockets) socket.destroy();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
}
