import dns from "node:dns";
import { lookup } from "node:dns/promises";
import net, { createServer } from "node:net";
import tls from "node:tls";

import { connect } from "mqtt";
import { describe, expect, it } from "vitest";

import {
  NonLocalNetworkError,
  assertLocalBroker,
  connectTarget,
  isLocalHost,
  isNetworkGuardInstalled,
  takeRefusedHosts
} from "./local-network";

/**
 * The guard is installed by the setup file. The attempts below use only reserved names
 * (`.example.invalid`), never a real provider host: if the guard itself were broken, nothing real
 * could be reached. `takeRefusedHosts` proves that the guard refused them, and clears the record.
 */
const REMOTE = "broker.example.invalid";

describe("the no-outside-contact guard", () => {
  it("knows this machine's names and addresses", () => {
    for (const host of ["localhost", "LOCALHOST", "127.0.0.1", "127.1.2.3", "::1", "[::1]", ""])
      expect(isLocalHost(host), host).toBe(true);
    for (const host of [
      REMOTE,
      "localhost.example.invalid",
      "127.0.0.1.example.invalid",
      "0.0.0.0",
      "192.0.2.10",
      "::ffff:192.0.2.10"
    ])
      expect(isLocalHost(host), host).toBe(false);
  });

  it("accepts only a broker on this machine", () => {
    expect(assertLocalBroker("mqtt://127.0.0.1:1883")).toBe("mqtt://127.0.0.1:1883");
    expect(assertLocalBroker("mqtt://localhost:1883")).toBe("mqtt://localhost:1883");
    expect(() => assertLocalBroker(`mqtts://${REMOTE}:9000`)).toThrow(NonLocalNetworkError);
  });

  it("reads the target of every form of connect", () => {
    expect(connectTarget([1883, REMOTE])).toBe(REMOTE);
    expect(connectTarget([{ port: 1, host: REMOTE }])).toBe(REMOTE);
    expect(connectTarget([[{ port: 1, host: REMOTE }, null]])).toBe(REMOTE);
    expect(connectTarget([1883])).toBe("localhost");
    expect(connectTarget(["/run/synthetic.sock"])).toBeNull();
    expect(connectTarget([{ path: "\\\\.\\pipe\\synthetic" }])).toBeNull();
  });

  it("refuses the MQTT library, fetch, sockets, TLS and lookups before they start", async () => {
    expect(isNetworkGuardInstalled()).toBe(true);

    const failure = await new Promise<unknown>((resolve) => {
      try {
        const client = connect(`mqtts://${REMOTE}:9000`, { reconnectPeriod: 0 });
        client.on("error", (error) => {
          client.end(true);
          resolve(error);
        });
      } catch (error) {
        resolve(error);
      }
    });
    expect(failure).toBeInstanceOf(NonLocalNetworkError);
    expect(new Set(takeRefusedHosts())).toEqual(new Set([REMOTE]));

    await expect(fetch(`https://${REMOTE}/`)).rejects.toThrow();
    expect(() => net.connect(443, REMOTE)).toThrow(NonLocalNetworkError);
    expect(() => tls.connect({ host: REMOTE, port: 443 })).toThrow(NonLocalNetworkError);
    expect(() => dns.lookup(REMOTE, () => undefined)).toThrow(NonLocalNetworkError);
    expect(() => lookup(REMOTE)).toThrow(NonLocalNetworkError);
    expect(takeRefusedHosts()).toEqual([REMOTE, REMOTE, REMOTE, REMOTE, REMOTE]);
  });

  it("leaves connections to this machine alone", async () => {
    const server = createServer((socket) => socket.end());
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const { port } = server.address() as net.AddressInfo;
    await new Promise<void>((resolve, reject) => {
      const socket = net.connect(port, "localhost");
      socket.on("error", reject).on("close", () => resolve());
      socket.resume();
    });
    await new Promise((resolve) => server.close(resolve));
    expect(takeRefusedHosts()).toEqual([]);
  });
});
