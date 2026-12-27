import { createServer, type Socket } from "node:net";
import type { AddressInfo } from "node:net";

import { afterEach, describe, expect, it, vi } from "vitest";

import { createDatabase, createOperationsDatabase } from "./client";

/**
 * A server that speaks just enough of PostgreSQL's protocol to accept a login and answer one
 * query, and then drops the connection, as a restarting database does.
 */
async function startFakePostgres() {
  const sockets = new Set<Socket>();
  const message = (type: string, body: Buffer) => {
    const length = Buffer.alloc(4);
    length.writeInt32BE(body.length + 4);
    return Buffer.concat([Buffer.from(type), length, body]);
  };
  const ready = message("Z", Buffer.from("I"));
  const server = createServer((socket) => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
    socket.on("error", () => undefined);
    let started = false;
    socket.on("data", (data) => {
      if (!started) {
        started = true;
        socket.write(Buffer.concat([message("R", Buffer.alloc(4)), ready]));
      } else if (data[0] === "Q".charCodeAt(0))
        socket.write(Buffer.concat([message("C", Buffer.from("SELECT 0\0")), ready]));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return {
    url: `postgres://synthetic_user:synthetic_password@127.0.0.1:${port}/synthetic`,
    open: () => sockets.size,
    drop: () => sockets.forEach((socket) => socket.resetAndDestroy()),
    close: () => new Promise<void>((resolve) => void server.close(() => resolve()))
  };
}

const stop: (() => Promise<unknown>)[] = [];
afterEach(async () => {
  for (const close of stop.splice(0)) await close();
  vi.restoreAllMocks();
});

describe.each([
  ["createDatabase", createDatabase],
  ["createOperationsDatabase", createOperationsDatabase]
] as const)("%s", (_name, create) => {
  it("survives a dropped idle connection, logs a fixed code and connects again", async () => {
    const lines: string[] = [];
    vi.spyOn(process.stderr, "write").mockImplementation((line) => {
      lines.push(String(line));
      return true;
    });
    const server = await startFakePostgres();
    const { pool } = create(server.url);
    stop.push(
      () => pool.end(),
      () => server.close()
    );
    await pool.query("select 1");
    expect(pool.idleCount).toBe(1);

    // Without a listener, this `error` event ends the process (and this test run).
    server.drop();
    await vi.waitFor(() => expect(lines).toHaveLength(1));
    expect(JSON.parse(lines[0]!)).toEqual({
      level: "error",
      event: "database_connection_lost",
      at: expect.any(String)
    });
    expect(pool.totalCount).toBe(0);

    await pool.query("select 1");
    expect(server.open()).toBe(1);
  });

  it("survives a connection that is dropped while it is checked out", async () => {
    const server = await startFakePostgres();
    const { pool } = create(server.url);
    stop.push(
      () => pool.end(),
      () => server.close()
    );
    const client = await pool.connect();
    await client.query("select 1");
    const ended = new Promise((resolve) => client.once("end", resolve));
    server.drop();
    await ended;
    client.release(true);
    await pool.query("select 1");
    expect(server.open()).toBe(1);
  });
});
