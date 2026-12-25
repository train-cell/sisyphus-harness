import { spawnSync } from "node:child_process";
import dgram from "node:dgram";
import dns from "node:dns";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import http2 from "node:http2";
import net from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type EgressGuard, egressChildEnv, installEgressGuard } from "../src/egress/guard.ts";

let guard: EgressGuard | undefined;
let folder = "";

beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), "egress-test-"));
});

afterEach(() => {
  guard?.uninstall();
  guard = undefined;
  rmSync(folder, { recursive: true, force: true });
});

function codeOf(error: unknown): string {
  return (error as { code?: string }).code ?? "no-code";
}

function connectOnce(host: string, port: number): Promise<string> {
  return new Promise((resolve) => {
    const socket = net.connect({ host, port });
    socket.once("connect", () => {
      socket.destroy();
      resolve("connected");
    });
    socket.once("error", (error) => resolve(codeOf(error)));
  });
}

describe("egress guard", () => {
  it("stops and records a TCP connection to a public address without touching the network", async () => {
    guard = installEgressGuard({ allowLoopbackPorts: [] });
    expect(await connectOnce("192.0.2.1", 9)).toBe("ERR_EGRESS_BLOCKED");
    expect(guard.attempts).toEqual([
      expect.objectContaining({ kind: "net", host: "192.0.2.1", port: 9 }),
    ]);
    expect(() => guard?.assertZeroExternalEgress()).toThrow(/ERR_EGRESS_RECORDED/);
  });

  it("refuses fetch to an outside address and records it as fetch", async () => {
    guard = installEgressGuard({ allowLoopbackPorts: [] });
    await expect(fetch("https://outside.invalid/path")).rejects.toMatchObject({
      code: "ERR_EGRESS_BLOCKED",
    });
    expect(guard.attempts.map((item) => item.kind)).toEqual(["fetch"]);
  });

  it("refuses name lookups for outside names and records them as dns", async () => {
    guard = installEgressGuard({ allowLoopbackPorts: [] });
    const error = await new Promise<unknown>((resolve) =>
      dns.lookup("outside.invalid", (failure) => resolve(failure)),
    );
    expect(codeOf(error)).toBe("ERR_EGRESS_BLOCKED");
    expect(guard.attempts).toEqual([
      expect.objectContaining({ kind: "dns", host: "outside.invalid" }),
    ]);
  });

  it("refuses UDP to an outside address and records it as dgram", async () => {
    guard = installEgressGuard({ allowLoopbackPorts: [] });
    const socket = dgram.createSocket("udp4");
    const error = await new Promise<unknown>((resolve) =>
      socket.send("ping", 9, "192.0.2.1", (failure) => resolve(failure)),
    );
    socket.close();
    expect(codeOf(error)).toBe("ERR_EGRESS_BLOCKED");
    expect(guard.attempts).toEqual([
      expect.objectContaining({ kind: "dgram", host: "192.0.2.1", port: 9 }),
    ]);
  });

  it("refuses an HTTP/2 session to an outside address before any socket opens", () => {
    guard = installEgressGuard({ allowLoopbackPorts: [] });
    expect(() => http2.connect("https://outside.invalid")).toThrow(/ERR_EGRESS_BLOCKED/);
    expect(guard.attempts).toEqual([
      expect.objectContaining({ kind: "http2", host: "outside.invalid", port: 443 }),
    ]);
  });

  it("lets a loopback connection through only on a named port, and blocks other loopback ports", async () => {
    const server = net.createServer((socket) => socket.end());
    await new Promise<void>((resolve, fail) => {
      server.once("error", fail);
      server.listen(0, "127.0.0.1", () => resolve());
    });
    const port = (server.address() as net.AddressInfo).port;
    try {
      guard = installEgressGuard({ allowLoopbackPorts: [port] });
      expect(await connectOnce("127.0.0.1", port)).toBe("connected");
      expect(guard.attempts).toEqual([]);
      expect(await connectOnce("127.0.0.1", port + 1)).toBe("ERR_EGRESS_BLOCKED");
      guard.allowLoopbackPort(port + 1);
      expect(guard.attempts).toHaveLength(1);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it("passes the assertion when nothing was recorded, and restores the originals on uninstall", () => {
    const original = net.Socket.prototype.connect;
    guard = installEgressGuard({ allowLoopbackPorts: [] });
    expect(net.Socket.prototype.connect).not.toBe(original);
    expect(() => guard?.assertZeroExternalEgress()).not.toThrow();
    guard.uninstall();
    expect(net.Socket.prototype.connect).toBe(original);
    guard = undefined;
  });

  it("refuses a second installation in the same process", () => {
    guard = installEgressGuard({ allowLoopbackPorts: [] });
    expect(() => installEgressGuard({ allowLoopbackPorts: [] })).toThrow(
      /ERR_EGRESS_ALREADY_INSTALLED/,
    );
  });

  it("applies the same guard to a child Node process and reports its attempts to a file", () => {
    const report = join(folder, "egress.jsonl");
    guard = installEgressGuard({ allowLoopbackPorts: [], reportFile: report });
    const script = join(folder, "child.mjs");
    writeFileSync(
      script,
      "const r = await fetch('https://outside.invalid/').catch((e) => e.code); console.log(r);",
    );
    const env = {
      ...process.env,
      ...egressChildEnv({ allowLoopbackPorts: [], reportFile: report }),
    };
    const run = spawnSync(process.execPath, [script], { env, encoding: "utf8" });
    expect(run.stdout.trim()).toBe("ERR_EGRESS_BLOCKED");
    expect(existsSync(report)).toBe(true);
    const lines = readFileSync(report, "utf8").trim().split("\n");
    expect(JSON.parse(lines[0] ?? "{}")).toMatchObject({ kind: "fetch" });
    expect(() => guard?.assertZeroExternalEgress()).toThrow(/ERR_EGRESS_RECORDED/);
  });
});
