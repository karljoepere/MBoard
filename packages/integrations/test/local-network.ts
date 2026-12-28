import dns from "node:dns";
import dnsPromises from "node:dns/promises";
import { syncBuiltinESMExports } from "node:module";
import net from "node:net";

/**
 * M12f: no test may contact BMW, or any other host outside this machine. The guard refuses a
 * connection (and a name lookup) to anything that isn't this machine *before* it starts, and
 * remembers it, so that code which swallows connection errors can't hide it: the setup file fails
 * the test afterwards as well.
 */
export class NonLocalNetworkError extends Error {
  constructor(readonly host: string) {
    super(`Tests may connect only to this machine; a connection to "${host}" was refused.`);
    this.name = "NonLocalNetworkError";
  }
}

export function isLocalHost(host: string | null | undefined): boolean {
  // Node connects to localhost when no host is given.
  if (host === undefined || host === null || host === "") return true;
  const name = host.toLowerCase().replace(/^\[|\]$/g, "");
  if (name === "localhost" || name === "::1") return true;
  return net.isIPv4(name) && name.startsWith("127.");
}

/** For everything that is given a broker address: throws unless the broker is on this machine. */
export function assertLocalBroker(url: string): string {
  const { hostname } = new URL(url);
  if (!hostname || !isLocalHost(hostname)) throw new NonLocalNetworkError(hostname || url);
  return url;
}

/** The host a `Socket.connect` call goes to; `null` for a pipe or a Unix socket. */
export function connectTarget(args: readonly unknown[]): string | null {
  // `net.connect` passes its arguments on as one normalized array.
  const [first, second] = Array.isArray(args[0]) ? (args[0] as unknown[]) : args;
  if (first && typeof first === "object") {
    const options = first as { host?: unknown; path?: unknown };
    if (typeof options.path === "string") return null;
    return typeof options.host === "string" ? options.host : "localhost";
  }
  if (typeof first === "string" && !/^\d+$/.test(first)) return null;
  return typeof second === "string" ? second : "localhost";
}

const refused: string[] = [];

/** The hosts refused since the last call. */
export function takeRefusedHosts(): string[] {
  return refused.splice(0);
}

function refuse(host: string): never {
  refused.push(host);
  throw new NonLocalNetworkError(host);
}

const INSTALLED = Symbol.for("mboard.test.network-guard");

export function isNetworkGuardInstalled(): boolean {
  return (net.Socket.prototype as net.Socket & { [INSTALLED]?: true })[INSTALLED] === true;
}

export function installNetworkGuard(): void {
  if (isNetworkGuardInstalled()) return;
  const prototype = net.Socket.prototype as net.Socket & { [INSTALLED]?: true };
  prototype[INSTALLED] = true;

  const connect = prototype.connect as (...args: unknown[]) => net.Socket;
  prototype.connect = function guardedConnect(this: net.Socket, ...args: unknown[]) {
    const host = connectTarget(args);
    if (host !== null && !isLocalHost(host)) refuse(host);
    return connect.apply(this, args);
  } as typeof prototype.connect;

  for (const target of [dns, dnsPromises] as unknown as Array<Record<string, unknown>>)
    for (const name of ["lookup", "resolve", "resolve4", "resolve6", "resolveAny"]) {
      const original = target[name] as (...args: unknown[]) => unknown;
      target[name] = function guardedLookup(...args: unknown[]) {
        const host = String(args[0]);
        if (!isLocalHost(host) && net.isIP(host) === 0) refuse(host);
        return original.apply(target, args);
      };
    }
  syncBuiltinESMExports();
}
