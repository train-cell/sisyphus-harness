/**
 * Egress guard: stops and records every outgoing connection of this process (plan §0 rule 5, §13). A
 * test or demo that tries to leave the machine gets an error, and the attempt is kept in memory and,
 * for child processes, in a report file. Loopback connections pass only on named ports.
 */

import dgram from "node:dgram";
import dns from "node:dns";
import { appendFileSync, existsSync, readFileSync } from "node:fs";
import http2 from "node:http2";
import net from "node:net";
import tls from "node:tls";
import { fileURLToPath } from "node:url";
import { TestkitError } from "../errors.ts";

export type EgressKind = "net" | "tls" | "dns" | "dgram" | "fetch" | "http2";

export interface EgressAttempt {
  kind: EgressKind;
  host: string;
  port: number | null;
  atMs: number;
}

export interface EgressGuardOptions {
  allowLoopbackPorts: readonly number[];
  /** A file that child processes append their attempts to, one JSON line each. */
  reportFile?: string;
}

export interface EgressGuard {
  readonly attempts: readonly EgressAttempt[];
  allowLoopbackPort(port: number): void;
  /** Throws ERR_EGRESS_RECORDED when any attempt was stopped in this process or in a child. */
  assertZeroExternalEgress(): void;
  uninstall(): void;
}

type AnyFunction = (...args: unknown[]) => unknown;
let installed = false;

function isLoopback(host: string): boolean {
  return host === "localhost" || host === "::1" || host.startsWith("127.");
}

function bareHost(text: string): string {
  return text.startsWith("[") && text.endsWith("]") ? text.slice(1, -1) : text;
}

/** Replaces one method and returns the function that puts the original back. */
function replaceMethod(target: object, key: string, value: AnyFunction): () => void {
  const record = target as Record<string, unknown>;
  const original = record[key];
  record[key] = value;
  return () => {
    record[key] = original;
  };
}

function lastFunction(args: unknown[]): ((...values: unknown[]) => unknown) | undefined {
  const last = args[args.length - 1];
  return typeof last === "function" ? (last as (...values: unknown[]) => unknown) : undefined;
}

function urlTarget(text: string): { host: string; port: number } {
  const url = new URL(text);
  const defaultPort = url.protocol === "http:" || url.protocol === "ws:" ? 80 : 443;
  return { host: bareHost(url.hostname), port: url.port === "" ? defaultPort : Number(url.port) };
}

export function installEgressGuard(options: EgressGuardOptions): EgressGuard {
  if (installed)
    throw new TestkitError(
      "ERR_EGRESS_ALREADY_INSTALLED",
      "the egress guard is already installed here",
    );
  installed = true;
  const allowed = new Set<number>(options.allowLoopbackPorts);
  const reportFile = options.reportFile;
  const attempts: EgressAttempt[] = [];
  const restores: Array<() => void> = [];

  const allowedConnect = (host: string, port: number | null): boolean =>
    isLoopback(host) && port !== null && allowed.has(port);

  const record = (kind: EgressKind, host: string, port: number | null): TestkitError => {
    const entry: EgressAttempt = { kind, host, port, atMs: Date.now() };
    attempts.push(entry);
    if (reportFile !== undefined) {
      try {
        appendFileSync(reportFile, `${JSON.stringify(entry)}\n`);
      } catch {
        // intentionally ignored: the attempt is also kept in memory, so the assertion still fails.
      }
    }
    const where = port === null ? host : `${host}:${port}`;
    return new TestkitError(
      "ERR_EGRESS_BLOCKED",
      `an outgoing ${kind} connection to ${where} was stopped`,
    );
  };

  // TCP and TLS: every socket connect, including the ones that http, https and fetch make.
  const socketProto = net.Socket.prototype as unknown as { connect: AnyFunction };
  const originalConnect = socketProto.connect;
  restores.push(
    replaceMethod(
      net.Socket.prototype,
      "connect",
      function guardedConnect(this: net.Socket, ...args: unknown[]): unknown {
        // Node sometimes passes the normalized arguments as one list; the target is read from that list.
        const inspected: unknown[] = Array.isArray(args[0]) ? (args[0] as unknown[]) : args;
        const first = inspected[0];
        if (typeof first === "string") return Reflect.apply(originalConnect, this, args);
        const options =
          typeof first === "object" && first !== null ? (first as Record<string, unknown>) : null;
        if (options !== null && typeof options.path === "string")
          return Reflect.apply(originalConnect, this, args);
        const port =
          options !== null ? Number(options.port) : typeof first === "number" ? first : Number.NaN;
        const hostValue = options !== null ? options.host : inspected[1];
        const host = bareHost(typeof hostValue === "string" ? hostValue : "localhost");
        const target = Number.isInteger(port) ? port : null;
        if (allowedConnect(host, target)) return Reflect.apply(originalConnect, this, args);
        const kind: EgressKind = this instanceof tls.TLSSocket ? "tls" : "net";
        const error = record(kind, host, target);
        process.nextTick(() => this.destroy(error));
        return this;
      },
    ),
  );

  // Name lookups: a loopback name is allowed, any other name is a lookup that would leave the machine.
  for (const name of ["lookup", "resolve", "resolve4", "resolve6"]) {
    const original = (dns as unknown as Record<string, AnyFunction>)[name];
    if (original === undefined) continue;
    restores.push(
      replaceMethod(dns, name, (...args: unknown[]) => {
        const host = typeof args[0] === "string" ? args[0] : "";
        if (isLoopback(host)) return Reflect.apply(original, dns, args);
        const error = record("dns", host, null);
        const callback = lastFunction(args);
        if (callback !== undefined) process.nextTick(() => callback(error));
        return undefined;
      }),
    );
  }
  const promises = dns.promises as unknown as Record<string, AnyFunction>;
  for (const name of ["lookup", "resolve", "resolve4", "resolve6"]) {
    const original = promises[name];
    if (original === undefined) continue;
    restores.push(
      replaceMethod(dns.promises, name, (...args: unknown[]) => {
        const host = typeof args[0] === "string" ? args[0] : "";
        if (isLoopback(host)) return Reflect.apply(original, dns.promises, args);
        return Promise.reject(record("dns", host, null));
      }),
    );
  }

  // UDP: a send to an address that is not allowed is refused with the callback or an error event.
  const dgramProto = dgram.Socket.prototype as unknown as {
    send: AnyFunction;
    connect: AnyFunction;
  };
  const originalSend = dgramProto.send;
  const originalDgramConnect = dgramProto.connect;
  restores.push(
    replaceMethod(
      dgram.Socket.prototype,
      "send",
      function guardedSend(this: dgram.Socket, ...args: unknown[]): unknown {
        const index = args.findIndex(
          (value, position) => position > 0 && typeof value === "string",
        );
        if (index < 1) return Reflect.apply(originalSend, this, args);
        const host = bareHost(String(args[index]));
        const port = Number(args[index - 1]);
        if (allowedConnect(host, port)) return Reflect.apply(originalSend, this, args);
        const error = record("dgram", host, port);
        const callback = lastFunction(args);
        if (callback !== undefined) process.nextTick(() => callback(error));
        else process.nextTick(() => this.emit("error", error));
        return undefined;
      },
    ),
  );
  restores.push(
    replaceMethod(
      dgram.Socket.prototype,
      "connect",
      function guardedDgramConnect(this: dgram.Socket, ...args: unknown[]): unknown {
        const port = Number(args[0]);
        const host = bareHost(typeof args[1] === "string" ? args[1] : "localhost");
        if (allowedConnect(host, port)) return Reflect.apply(originalDgramConnect, this, args);
        throw record("dgram", host, port);
      },
    ),
  );

  // HTTP/2 sessions are refused before any socket opens.
  const originalHttp2 = http2.connect;
  restores.push(
    replaceMethod(http2, "connect", (...args: unknown[]): unknown => {
      const target = urlTarget(String(args[0]));
      if (allowedConnect(target.host, target.port))
        return Reflect.apply(originalHttp2, http2, args);
      throw record("http2", target.host, target.port);
    }),
  );

  // fetch: the global one, which Node uses for every request made with it.
  const originalFetch = globalThis.fetch as unknown as AnyFunction;
  restores.push(
    replaceMethod(globalThis, "fetch", (...args: unknown[]): unknown => {
      const input = args[0];
      const text =
        typeof input === "string"
          ? input
          : input instanceof URL
            ? input.href
            : String((input as { url?: unknown }).url ?? "");
      let target: { host: string; port: number };
      try {
        target = urlTarget(text);
      } catch {
        target = { host: "unknown", port: null } as unknown as { host: string; port: number };
      }
      if (target.port !== null && allowedConnect(target.host, target.port))
        return Reflect.apply(originalFetch, globalThis, args);
      return Promise.reject(record("fetch", target.host, target.port));
    }),
  );

  const readReport = (): EgressAttempt[] => {
    if (reportFile === undefined || !existsSync(reportFile)) return [];
    return readFileSync(reportFile, "utf8")
      .split("\n")
      .filter((line) => line.trim().length > 0)
      .map((line) => JSON.parse(line) as EgressAttempt);
  };

  return {
    attempts,
    allowLoopbackPort(port: number): void {
      allowed.add(port);
    },
    assertZeroExternalEgress(): void {
      const all = [...attempts, ...readReport()];
      if (all.length === 0) return;
      const kinds = [...new Set(all.map((item) => item.kind))].join(", ");
      throw new TestkitError(
        "ERR_EGRESS_RECORDED",
        `${all.length} outgoing connection(s) were stopped (${kinds})`,
      );
    },
    uninstall(): void {
      for (const restore of restores.reverse()) restore();
      restores.length = 0;
      installed = false;
    },
  };
}

/** The environment that lets a child Node process load the same guard from the preload file. */
export function egressChildEnv(options: EgressGuardOptions): Record<string, string> {
  const preload = fileURLToPath(new URL("./preload.ts", import.meta.url));
  if (/\s/.test(preload))
    throw new TestkitError(
      "ERR_EGRESS_PATH",
      "the preload path has a space, which NODE_OPTIONS cannot carry",
    );
  const existing = process.env.NODE_OPTIONS ?? "";
  const env: Record<string, string> = {
    NODE_OPTIONS: [existing, `--import=${preload}`].filter((part) => part.length > 0).join(" "),
    HARNESS_EGRESS_ALLOW: options.allowLoopbackPorts.join(","),
  };
  if (options.reportFile !== undefined) env.HARNESS_EGRESS_REPORT = options.reportFile;
  return env;
}
