/**
 * Ways around the egress guard. Each one was open once. Every target is a reserved address (RFC 5737), a
 * `.invalid` name or a socket on this machine, so that a broken guard still contacts nobody.
 */
import { spawnSync } from "node:child_process";
import dgram from "node:dgram";
import dns, { lookup as namedLookup, resolve4 as namedResolve4 } from "node:dns";
import { resolveTxt as namedPromiseTxt } from "node:dns/promises";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import http2, { connect as namedHttp2 } from "node:http2";
import net from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import tls from "node:tls";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type EgressGuard, egressChildEnv, installEgressGuard } from "../src/egress/guard.ts";

const OUTSIDE = "192.0.2.1";
let guard: EgressGuard | undefined;
let folder = "";
let server: net.Server;
let port = 0;
/** Stands in for the name server of this machine, so that a query that gets through is seen here. */
let nameServer: dgram.Socket;
let queries = 0;

beforeEach(async () => {
  folder = mkdtempSync(join(tmpdir(), "egress-holes-"));
  server = net.createServer((socket) => socket.end());
  await new Promise<void>((resolve, fail) => {
    server.once("error", fail);
    server.listen(0, "127.0.0.1", () => resolve());
  });
  port = (server.address() as net.AddressInfo).port;
  nameServer = dgram.createSocket("udp4");
  await new Promise<void>((resolve, fail) => {
    nameServer.once("error", fail);
    nameServer.bind(0, "127.0.0.1", () => resolve());
  });
  queries = 0;
  nameServer.on("message", () => {
    queries += 1;
  });
});

afterEach(async () => {
  guard?.uninstall();
  guard = undefined;
  await new Promise<void>((resolve) => server.close(() => resolve()));
  await new Promise<void>((resolve) => nameServer.close(() => resolve()));
  rmSync(folder, { recursive: true, force: true });
});

function codeOf(error: unknown): string {
  return (error as { code?: string } | null | undefined)?.code ?? "no error";
}

/** Starts one connection and says how it ended. Half a second without an answer means: not stopped. */
function connectWith(start: (socket: net.Socket) => void): Promise<string> {
  return new Promise((resolve) => {
    const socket = new net.Socket();
    const end = (result: string): void => {
      socket.destroy();
      resolve(result);
    };
    socket.setTimeout(500, () => end("not stopped"));
    socket.once("connect", () => end("connected"));
    socket.once("error", (error) => end(codeOf(error)));
    start(socket);
  });
}

describe("egress guard: every way to name a TCP target", () => {
  const targets: Array<[string, (socket: net.Socket) => void]> = [
    ["the port as text", (socket) => socket.connect("9" as unknown as number, OUTSIDE)],
    ["an empty path beside a host", (socket) => socket.connect({ path: "", host: OUTSIDE, port })],
    [
      "the port as text in the options",
      (socket) => socket.connect({ host: OUTSIDE, port: "9" as unknown as number }),
    ],
    [
      "a name that only begins with 127.",
      (socket) => socket.connect({ host: "127.outside.invalid", port }),
    ],
    [
      "localhost with a lookup that answers an outside address",
      (socket) =>
        socket.connect({
          host: "localhost",
          port,
          lookup: (_name, options, done) => {
            if (options.all === true) done(null, [{ address: OUTSIDE, family: 4 }]);
            else done(null, OUTSIDE, 4);
          },
        }),
    ],
  ];

  it.each(targets)("stops %s", async (_title, start) => {
    guard = installEgressGuard({ allowLoopbackPorts: [port] });
    expect(await connectWith(start)).toBe("ERR_EGRESS_BLOCKED");
    expect(guard.attempts).toEqual([expect.objectContaining({ kind: "net" })]);
  });

  it("names a TLS connection as tls", async () => {
    guard = installEgressGuard({ allowLoopbackPorts: [port] });
    const error = await new Promise<unknown>((resolve) => {
      tls.connect({ host: OUTSIDE, port: 443 }).once("error", resolve);
    });
    expect(codeOf(error)).toBe("ERR_EGRESS_BLOCKED");
    expect(guard.attempts).toEqual([
      expect.objectContaining({ kind: "tls", host: OUTSIDE, port: 443 }),
    ]);
  });

  it.each(["127.0.0.1", "127.9.9.9", "localhost", "LocalHost", "::ffff:127.0.0.1", "::1"])(
    "counts %s as this machine: it is not recorded",
    async (host) => {
      guard = installEgressGuard({ allowLoopbackPorts: [port] });
      expect(await connectWith((socket) => socket.connect({ host, port }))).not.toBe(
        "ERR_EGRESS_BLOCKED",
      );
      expect(guard.attempts).toEqual([]);
    },
  );

  it("lets a Unix socket through, and every loopback port when it is asked to", async () => {
    const path = join(folder, "s.sock");
    const local = net.createServer((socket) => socket.end());
    await new Promise<void>((resolve) => local.listen(path, () => resolve()));
    try {
      guard = installEgressGuard({ allowLoopbackPorts: "all" });
      expect(await connectWith((socket) => socket.connect(path))).toBe("connected");
      expect(await connectWith((socket) => socket.connect({ path }))).toBe("connected");
      expect(await connectWith((socket) => socket.connect(port, "127.0.0.1"))).toBe("connected");
      expect(await connectWith((socket) => socket.connect(port, OUTSIDE))).toBe(
        "ERR_EGRESS_BLOCKED",
      );
      expect(guard.attempts).toHaveLength(1);
    } finally {
      await new Promise<void>((resolve) => local.close(() => resolve()));
    }
  });
});

describe("egress guard: name lookups", () => {
  /** Runs one query against the name server of this test. A second without an answer: it was sent. */
  async function ask(start: (done: (error: unknown) => void) => void): Promise<string> {
    return Promise.race([
      new Promise<string>((resolve) => start((error) => resolve(codeOf(error)))),
      new Promise<string>((resolve) => setTimeout(() => resolve("sent"), 1000)),
    ]);
  }

  const kinds = Object.keys(dns).filter((name) => /^(resolve|reverse)/.test(name));

  it("knows the query functions of this Node version", () => {
    expect(kinds).toEqual(
      expect.arrayContaining(["resolve", "resolveMx", "resolveTxt", "reverse"]),
    );
  });

  it("stops every query function of dns, dns.promises and both resolver classes", async () => {
    const own = [`127.0.0.1:${nameServer.address().port}`];
    const before = dns.getServers();
    dns.setServers(own);
    const resolver = new dns.Resolver({ timeout: 200, tries: 1 });
    resolver.setServers(own);
    const promised = new dns.promises.Resolver({ timeout: 200, tries: 1 });
    promised.setServers(own);
    try {
      guard = installEgressGuard({ allowLoopbackPorts: [port] });
      const results: string[] = [];
      for (const name of kinds) {
        // localhost too: these functions ask the name server and never read the hosts file.
        const host = name === "reverse" ? OUTSIDE : "localhost";
        const call = (target: object, ...rest: unknown[]): unknown =>
          (target as Record<string, (...args: unknown[]) => unknown>)[name]?.(host, ...rest);
        results.push(await ask((done) => call(dns, done)));
        results.push(await ask((done) => call(resolver, done)));
        results.push(
          await ask((done) => void (call(dns.promises) as Promise<unknown>).then(done, done)),
        );
        results.push(
          await ask((done) => void (call(promised) as Promise<unknown>).then(done, done)),
        );
      }
      expect(new Set(results)).toEqual(new Set(["ERR_EGRESS_BLOCKED"]));
      expect(guard.attempts).toHaveLength(kinds.length * 4);
      expect(new Set(guard.attempts.map((item) => item.kind))).toEqual(new Set(["dns"]));
      expect(queries).toBe(0);
    } finally {
      dns.setServers(before);
    }
  });

  it("stops lookupService for an outside address", async () => {
    guard = installEgressGuard({ allowLoopbackPorts: [] });
    expect(await ask((done) => dns.lookupService(OUTSIDE, 80, done))).toBe("ERR_EGRESS_BLOCKED");
    await expect(dns.promises.lookupService(OUTSIDE, 80)).rejects.toMatchObject({
      code: "ERR_EGRESS_BLOCKED",
    });
    expect(guard.attempts).toHaveLength(2);
  });

  it("covers functions that a module imported by name before the guard came", async () => {
    guard = installEgressGuard({ allowLoopbackPorts: [] });
    expect(await ask((done) => namedLookup("outside.invalid", done))).toBe("ERR_EGRESS_BLOCKED");
    expect(await ask((done) => namedResolve4("outside.invalid", done))).toBe("ERR_EGRESS_BLOCKED");
    await expect(namedPromiseTxt("outside.invalid")).rejects.toMatchObject({
      code: "ERR_EGRESS_BLOCKED",
    });
    expect(() => namedHttp2(`https://${OUTSIDE}`)).toThrow(/ERR_EGRESS_BLOCKED/);
    expect(guard.attempts).toHaveLength(4);
    guard.uninstall();
    guard = undefined;
    expect(namedLookup).toBe(dns.lookup);
    expect(namedHttp2).toBe(http2.connect);
  });

  it("does not record what needs no name server: an address, or localhost", async () => {
    guard = installEgressGuard({ allowLoopbackPorts: [] });
    expect(await ask((done) => dns.lookup(OUTSIDE, done))).toBe("no error");
    expect(await ask((done) => dns.lookup("localhost", done))).toBe("no error");
    expect(guard.attempts).toEqual([]);
  });
});

describe("egress guard: UDP and fetch", () => {
  function send(...args: unknown[]): Promise<string> {
    const socket = dgram.createSocket("udp4");
    return new Promise<string>((resolve) => {
      const done = (error: unknown): void => {
        socket.close();
        resolve(codeOf(error));
      };
      (socket.send as unknown as (...list: unknown[]) => void).call(socket, ...args, done);
    });
  }

  it("reads the target of each send form", async () => {
    const open = nameServer.address().port;
    guard = installEgressGuard({ allowLoopbackPorts: [open] });
    expect(await send("x", open, "127.0.0.1")).toBe("no error");
    expect(await send("x", String(open), "127.0.0.1")).toBe("no error");
    expect(await send(Buffer.from("xyz"), 0, 2, open, "localhost")).toBe("no error");
    expect(guard.attempts).toEqual([]);
    expect(await send("x", "9", OUTSIDE)).toBe("ERR_EGRESS_BLOCKED");
    expect(await send(Buffer.from("xyz"), 0, 2, 9, OUTSIDE)).toBe("ERR_EGRESS_BLOCKED");
    // Without an address the packet goes to this machine, but this port was not named.
    expect(await send("x", port)).toBe("ERR_EGRESS_BLOCKED");
    expect(guard.attempts.map((item) => [item.kind, item.host, item.port])).toEqual([
      ["dgram", OUTSIDE, 9],
      ["dgram", OUTSIDE, 9],
      ["dgram", "localhost", port],
    ]);
  });

  it("does not call a data: URL or a wrong URL an outgoing connection", async () => {
    guard = installEgressGuard({ allowLoopbackPorts: [] });
    expect(await (await fetch("data:text/plain,%CE%BD%CE%B1%CE%B9")).text()).toBe("ναι");
    await expect(fetch("/relative")).rejects.toThrow(TypeError);
    expect(guard.attempts).toEqual([]);
  });

  it("stops a redirect from this machine to an outside address", async () => {
    const http = await import("node:http");
    const local = http.createServer((_request, response) => {
      response.writeHead(302, { location: `http://${OUTSIDE}:8099/` }).end();
    });
    await new Promise<void>((resolve, fail) => {
      local.once("error", fail);
      local.listen(0, "127.0.0.1", () => resolve());
    });
    const open = (local.address() as net.AddressInfo).port;
    try {
      guard = installEgressGuard({ allowLoopbackPorts: [open] });
      await expect(fetch(`http://127.0.0.1:${open}/`)).rejects.toThrow();
      expect(guard.attempts).toEqual([
        expect.objectContaining({ kind: "net", host: OUTSIDE, port: 8099 }),
      ]);
    } finally {
      local.closeAllConnections();
      await new Promise<void>((resolve) => local.close(() => resolve()));
    }
  });
});

describe("egress guard: one guard on top of another", () => {
  it("keeps the attempts of a test's own guard away from the guard below when they were read", async () => {
    const below = installEgressGuard({ allowLoopbackPorts: "all", allowInner: true });
    try {
      const own = installEgressGuard({ allowLoopbackPorts: [] });
      expect(await connectWith((socket) => socket.connect(9, OUTSIDE))).toBe("ERR_EGRESS_BLOCKED");
      expect(own.attempts).toHaveLength(1);
      own.uninstall();
      expect(below.takeAttempts()).toEqual([]);
    } finally {
      below.uninstall();
    }
  });

  it("hands attempts that nobody read to the guard below, so that they cannot disappear", async () => {
    const below = installEgressGuard({ allowLoopbackPorts: "all", allowInner: true });
    try {
      const own = installEgressGuard({ allowLoopbackPorts: [] });
      await connectWith((socket) => socket.connect(9, OUTSIDE));
      own.uninstall();
      expect(below.takeAttempts()).toEqual([expect.objectContaining({ host: OUTSIDE, port: 9 })]);
      expect(below.takeAttempts()).toEqual([]);
      expect(() => below.assertZeroExternalEgress()).toThrow(/^ERR_EGRESS_RECORDED: 1 /);
    } finally {
      below.uninstall();
    }
  });

  it("refuses to take away a guard that has another one on top", () => {
    const below = installEgressGuard({ allowLoopbackPorts: "all", allowInner: true });
    const own = installEgressGuard({ allowLoopbackPorts: [] });
    expect(() => below.uninstall()).toThrow(/ERR_EGRESS_ORDER/);
    own.uninstall();
    below.uninstall();
  });
});

describe("egress guard: child processes", () => {
  const child = "await fetch('http://192.0.2.1:9/').catch(() => {});";

  function runChild(
    script: string,
    env: Record<string, string>,
  ): { status: number | null; stderr: string } {
    const file = join(folder, "child.mjs");
    writeFileSync(file, script);
    const run = spawnSync(process.execPath, [file], {
      env: { PATH: process.env.PATH ?? "", ...env },
      encoding: "utf8",
    });
    return { status: run.status, stderr: run.stderr };
  }

  it("covers the worker threads of a child", () => {
    const reportFile = join(folder, "report.jsonl");
    const worker = join(folder, "worker.mjs");
    writeFileSync(worker, child);
    const run = runChild(
      `import { Worker } from "node:worker_threads";
       new Worker(${JSON.stringify(worker)}).on("exit", (code) => { process.exitCode = code; });`,
      egressChildEnv({ allowLoopbackPorts: [], reportFile }),
    );
    expect(run).toEqual({ status: 0, stderr: "" });
    expect(readFileSync(reportFile, "utf8")).toContain("192.0.2.1");
  });

  it("counts an attempt once, also when parent and child share the report file", async () => {
    const reportFile = join(folder, "report.jsonl");
    guard = installEgressGuard({ allowLoopbackPorts: [], reportFile });
    await connectWith((socket) => socket.connect(9, OUTSIDE));
    expect(() => guard?.assertZeroExternalEgress()).toThrow(/^ERR_EGRESS_RECORDED: 1 /);
    runChild(child, egressChildEnv({ allowLoopbackPorts: [], reportFile }));
    expect(() => guard?.assertZeroExternalEgress()).toThrow(/^ERR_EGRESS_RECORDED: 2 /);
  });

  it("refuses to start a child whose attempts could not be reported", () => {
    const reportFile = join(folder, "no-such-folder", "report.jsonl");
    const run = runChild(
      "console.log('ran')",
      egressChildEnv({ allowLoopbackPorts: [], reportFile }),
    );
    expect(run.status).not.toBe(0);
    expect(run.stderr).toMatch(/ERR_EGRESS_REPORT/);
  });

  it("refuses a list of ports that is not a list of ports", () => {
    const env = egressChildEnv({ allowLoopbackPorts: [], reportFile: join(folder, "r.jsonl") });
    const run = runChild("console.log('ran')", { ...env, HARNESS_EGRESS_ALLOW: "80,many" });
    expect(run.status).not.toBe(0);
    expect(run.stderr).toMatch(/ERR_EGRESS_PORTS/);
  });

  it("counts a report line that was cut in the middle: it is a sign of an attempt", () => {
    const reportFile = join(folder, "report.jsonl");
    guard = installEgressGuard({ allowLoopbackPorts: [], reportFile });
    writeFileSync(reportFile, '{"kind":"net","ho');
    expect(() => guard?.assertZeroExternalEgress()).toThrow(/^ERR_EGRESS_RECORDED: 1 /);
  });

  it("works from a folder with a space and Greek letters in its path", () => {
    const copy = join(folder, "ο φάκελός μου");
    mkdirSync(copy);
    for (const name of ["egress", "errors.ts"])
      cpSync(new URL(`../src/${name}`, import.meta.url), join(copy, name), { recursive: true });
    const reportFile = join(folder, "report.jsonl");
    const program = join(copy, "env.mjs");
    writeFileSync(
      program,
      `import { egressChildEnv } from "./egress/guard.ts";
       console.log(JSON.stringify(egressChildEnv({ allowLoopbackPorts: [], reportFile: ${JSON.stringify(reportFile)} })));`,
    );
    const env = { PATH: process.env.PATH ?? "" };
    const made = spawnSync(process.execPath, [program], { env, encoding: "utf8" });
    expect(made.stderr).toBe("");
    const run = runChild(child, JSON.parse(made.stdout) as Record<string, string>);
    expect(run).toEqual({ status: 0, stderr: "" });
    expect(readFileSync(reportFile, "utf8")).toContain("192.0.2.1");
  });
});
