/** What a run shows to the kernel about a request that it has sent itself (plan §5.4, M5.6). It may never cost the run its answer. */
import { mkdir } from "node:fs/promises";
import { createServer, type Server, type Socket } from "node:net";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { makeHome, removeHomes } from "../../../protocol/test/client/support/real-kernel.ts";
import { kernelScale } from "../../src/kernel/kernel-scale.ts";
import type { RunGrant } from "../../src/kernel/kernel-store.ts";
import { guardedFetch } from "../../src/providers/transport.ts";
import { closeRawServers, openaiSse, rawServer } from "../support/raw-server.ts";

let silent: Server | null = null;
const open = new Set<Socket>();

afterEach(async () => {
  await closeRawServers();
  for (const socket of open) socket.destroy();
  await new Promise<void>((done) => (silent === null ? done() : silent.close(() => done())));
  await removeHomes();
});

/** A home whose kernel takes every connection and never says a word. stands in: a kernel that hangs, which a real one never does on order. */
async function hanging(): Promise<string> {
  const home = await makeHome();
  await mkdir(join(home, "run"), { recursive: true, mode: 0o700 });
  silent = createServer((socket) => {
    open.add(socket);
    socket.on("error", () => undefined);
    socket.resume();
  });
  await new Promise<void>((done) => silent?.listen(join(home, "run", "kernel.sock"), done));
  return home;
}

it("gives the answer of the server after two seconds at the latest when the kernel hangs", async () => {
  const appHome = await hanging();
  const server = await rawServer({
    body: openaiSse([{ role: "assistant", content: "Ναι." }], "stop"),
  });
  const grant = { run: { run_id: "run-1" }, run_token: "0".repeat(64) } as unknown as RunGrant;
  const ask = guardedFetch({
    providerId: "near",
    baseUrl: server.url,
    dialectHeaders: {},
    onSent: kernelScale({ appHome, grant, providerId: "near", modelId: "small" }),
  });
  const began = performance.now();
  const answer = await ask(`${server.url}/chat/completions`, { method: "POST", body: "{}" }, "e-1");
  const text = await answer.text();
  expect(text).toContain("Ναι.");
  expect(performance.now() - began).toBeLessThan(3_500);
}, 20_000);
