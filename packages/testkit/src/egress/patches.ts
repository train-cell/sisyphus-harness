/**
 * The Node functions that can open a connection, each replaced by one that asks the guard first
 * (plan §13). The targets are read by the same rules as Node reads them: a port may be text, an empty
 * path is no path, and a missing address is this machine.
 */
import dgram from "node:dgram";
import dns from "node:dns";
import http2 from "node:http2";
import { syncBuiltinESMExports } from "node:module";
import net from "node:net";
import tls from "node:tls";
import workers, { type WorkerOptions } from "node:worker_threads";
import type { TestkitError } from "../errors.ts";
import { isLoopback, urlTarget } from "./hosts.ts";

export type EgressKind = "net" | "tls" | "dns" | "dgram" | "fetch" | "http2";

export interface EgressRules {
  allows(host: string, port: number | null): boolean;
  /** Records the attempt and returns the error for the caller. */
  refuse(kind: EgressKind, host: string, port: number | null): TestkitError;
  /** The environment that puts a guard into a new thread. `env` is the one that the thread would get. */
  childEnv(env: Readonly<Record<string, string | undefined>>): Record<string, string>;
}

type AnyFunction = (...args: unknown[]) => unknown;
/** Queries to a name server. They never read the hosts file, so even `localhost` would leave. */
const QUERY = /^(?:resolve|reverse)/;

/** Replaces one method and returns the function that puts the original back. */
function replaceMethod(
  target: object,
  key: string,
  make: (original: AnyFunction) => AnyFunction,
): () => void {
  const record = target as Record<string, AnyFunction>;
  const original = record[key];
  if (original === undefined) throw new Error(`this Node version has no ${key} to guard`);
  record[key] = make(original);
  return () => {
    record[key] = original;
  };
}

function callbackOf(args: unknown[]): AnyFunction | undefined {
  const last = args[args.length - 1];
  return typeof last === "function" ? (last as AnyFunction) : undefined;
}

function portOf(value: unknown): number | null {
  const port = typeof value === "string" && value.trim() === "" ? Number.NaN : Number(value);
  return Number.isInteger(port) ? port : null;
}

/** The target of Socket.connect, or null for a Unix socket. */
function connectTarget(args: unknown[]): { host: string; port: number | null } | null {
  // Node sometimes passes its own normalized arguments as one list.
  const [first, second] = Array.isArray(args[0]) ? (args[0] as unknown[]) : args;
  if (typeof first === "object" && first !== null) {
    const options = first as Record<string, unknown>;
    if (options.path) return null;
    return { host: String(options.host || "localhost"), port: portOf(options.port) };
  }
  // Text that is not a number is the path of a Unix socket. Text that is a number is a port.
  if (typeof first === "string" && !(Number(first) >= 0)) return null;
  return { host: typeof second === "string" ? second : "localhost", port: portOf(first) };
}

function guardSockets(rules: EgressRules): () => void {
  const watched = new WeakSet<net.Socket>();
  return replaceMethod(
    net.Socket.prototype,
    "connect",
    (original) =>
      function guardedConnect(this: net.Socket, ...args: unknown[]): unknown {
        const target = connectTarget(args);
        if (target === null) return Reflect.apply(original, this, args);
        const { host, port } = target;
        const kind: EgressKind = this instanceof tls.TLSSocket ? "tls" : "net";
        if (!rules.allows(host, port)) {
          const error = rules.refuse(kind, host, port);
          process.nextTick(() => this.destroy(error));
          return this;
        }
        // An allowed name can still be answered with an outside address. Node tells before it connects.
        if (net.isIP(host) === 0 && !watched.has(this)) {
          watched.add(this);
          this.on("lookup", (_error: Error | null, address: unknown) => {
            // Already destroyed: a guard on top of this one has stopped and recorded it.
            if (this.destroyed || typeof address !== "string" || address === "") return;
            if (!isLoopback(address)) this.destroy(rules.refuse(kind, address, port));
          });
        }
        return Reflect.apply(original, this, args);
      },
  );
}

/** Name lookups. `answer` hands the error back in the way of the module: a callback or a promise. */
function guardNames(
  rules: EgressRules,
  target: object,
  answer: (error: TestkitError, args: unknown[]) => unknown,
): Array<() => void> {
  const refuse = (args: unknown[]): unknown => {
    const host = typeof args[0] === "string" ? args[0] : "unknown";
    return answer(rules.refuse("dns", host, null), args);
  };
  const restores: Array<() => void> = [];
  for (const name of Object.getOwnPropertyNames(target)) {
    if (QUERY.test(name))
      restores.push(
        replaceMethod(
          target,
          name,
          () =>
            (...args) =>
              refuse(args),
        ),
      );
    if (name !== "lookup" && name !== "lookupService") continue;
    restores.push(
      replaceMethod(target, name, (original) => (...args) => {
        const host = args[0];
        // An address needs no lookup, and Node itself refuses what is not a name.
        const stays =
          typeof host !== "string" ||
          host === "" ||
          isLoopback(host) ||
          (name === "lookup" && net.isIP(host) !== 0);
        return stays ? Reflect.apply(original, target, args) : refuse(args);
      }),
    );
  }
  return restores;
}

function isConnected(socket: dgram.Socket): boolean {
  try {
    socket.remoteAddress();
    return true;
  } catch {
    return false; // intentionally fixed: Node has no other way to say that a socket is not connected.
  }
}

function guardDatagrams(rules: EgressRules): Array<() => void> {
  return [
    replaceMethod(
      dgram.Socket.prototype,
      "send",
      (original) =>
        function guardedSend(this: dgram.Socket, ...args: unknown[]): unknown {
          // The target of a connected socket was checked when it was connected.
          if (isConnected(this)) return Reflect.apply(original, this, args);
          const [, second, third, fourth, fifth] = args;
          const hasRange = Boolean(fifth) || (Boolean(fourth) && typeof fourth !== "function");
          const [port, address] = hasRange ? [fourth, fifth] : [second, third];
          const host = typeof address === "string" && address !== "" ? address : "localhost";
          if (rules.allows(host, portOf(port))) return Reflect.apply(original, this, args);
          const error = rules.refuse("dgram", host, portOf(port));
          const callback = callbackOf(args);
          process.nextTick(() =>
            callback === undefined ? this.emit("error", error) : callback(error),
          );
          return undefined;
        },
    ),
    replaceMethod(
      dgram.Socket.prototype,
      "connect",
      (original) =>
        function guardedDgramConnect(this: dgram.Socket, ...args: unknown[]): unknown {
          const host = typeof args[1] === "string" && args[1] !== "" ? args[1] : "localhost";
          if (rules.allows(host, portOf(args[0]))) return Reflect.apply(original, this, args);
          throw rules.refuse("dgram", host, portOf(args[0]));
        },
    ),
  ];
}

/** fetch and HTTP/2 also end in a socket. They are replaced to record what the program really asked for. */
function guardHttp(rules: EgressRules): Array<() => void> {
  return [
    replaceMethod(http2, "connect", (original) => (...args) => {
      const target = urlTarget(String(args[0]));
      if (target === null || rules.allows(target.host, target.port))
        return Reflect.apply(original, http2, args);
      throw rules.refuse("http2", target.host, target.port);
    }),
    replaceMethod(globalThis, "fetch", (original) => (...args) => {
      const input = args[0];
      const target = urlTarget(input instanceof Request ? input.url : String(input));
      if (target === null || rules.allows(target.host, target.port))
        return Reflect.apply(original, globalThis, args);
      return Promise.reject(rules.refuse("fetch", target.host, target.port));
    }),
  ];
}

/**
 * A worker thread has its own copy of Node, without the patches of this one. So each new thread gets an
 * environment that loads the guard there too.
 */
function guardWorkers(rules: EgressRules): () => void {
  const record = workers as { Worker: typeof workers.Worker };
  const original = record.Worker;
  record.Worker = class Worker extends original {
    constructor(filename: string | URL, options: WorkerOptions = {}) {
      if (options.env === workers.SHARE_ENV) {
        // It must stay shared, so the guard goes into this environment. Node reads NODE_OPTIONS for such
        // a thread only when it gets a list of arguments, which may be empty.
        Object.assign(process.env, rules.childEnv(process.env));
        super(filename, { ...options, execArgv: options.execArgv ?? [] });
        return;
      }
      const env = (options.env as NodeJS.ProcessEnv | undefined) ?? process.env;
      super(filename, { ...options, env: { ...env, ...rules.childEnv(env) } });
    }
  };
  return () => {
    record.Worker = original;
  };
}

/** Puts every patch in place and returns the function that takes them all away again. */
export function patchNode(rules: EgressRules): () => void {
  const byCallback = (error: TestkitError, args: unknown[]): unknown => {
    const callback = callbackOf(args);
    if (callback !== undefined) process.nextTick(() => callback(error));
    return {};
  };
  const byPromise = (error: TestkitError): unknown => Promise.reject(error);
  const restores = [
    guardSockets(rules),
    ...guardNames(rules, dns, byCallback),
    ...guardNames(rules, dns.Resolver.prototype, byCallback),
    ...guardNames(rules, dns.promises, byPromise),
    ...guardNames(rules, dns.promises.Resolver.prototype, byPromise),
    ...guardDatagrams(rules),
    ...guardHttp(rules),
    guardWorkers(rules),
  ];
  // Without this, `import { lookup } from "node:dns"` would still give the unguarded function.
  syncBuiltinESMExports();
  return () => {
    for (const restore of restores.reverse()) restore();
    syncBuiltinESMExports();
  };
}
