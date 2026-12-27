/**
 * The first guide of the page (plan H13, M7.7): it is offered until the person has seen it, on this computer and not in one browser, and
 * it finds the model servers that answer. The real `web` command beside the real kernel. Every port in here belongs to this test.
 */
import {
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { signedIn, startPage, stopPages } from "../support/web-page.ts";
import { Workshop } from "../support/workshop.ts";

let shop: Workshop;
let ask: Awaited<ReturnType<typeof signedIn>>;
const servers: Server[] = [];
const heard: { port: number; url: string; authorization: string | undefined }[] = [];

/** stands in: a model server of another program, with the list that it offers. Its status 401 means that it wants a key. */
async function modelServer(status: number, body: string): Promise<number> {
  const server = createServer((request, response) => {
    const port = (server.address() as AddressInfo).port;
    heard.push({ port, url: request.url ?? "", authorization: request.headers.authorization });
    response.writeHead(status, { "content-type": "application/json" }).end(body);
  });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return (server.address() as AddressInfo).port;
}

beforeAll(async () => {
  shop = await Workshop.open({ keepsSecrets: true });
  ask = await signedIn(await startPage(shop));
}, 120_000);

afterAll(async () => {
  for (const server of servers) server.close();
  await stopPages();
  await shop.close();
});

const said = async (path: string, init: { method?: string; body?: unknown } = {}) => {
  const response = await ask(`/api/v1${path}`, init);
  return { status: response.status, ...((await response.json()) as { data: unknown }) };
};

describe("the first guide", () => {
  const file = () => join(shop.at.home, "config", "first-guide.json");

  it("is offered until it was seen, also to another browser and after a new start", async () => {
    expect(await said("/first-guide")).toMatchObject({ status: 200, data: { is_seen: false } });
    // Asking alone is no seeing, however often.
    expect(existsSync(file())).toBe(false);
    const seen = await said("/first-guide", {
      method: "POST",
      body: { command_id: "cmd-first-1" },
    });
    expect(seen).toMatchObject({ status: 200, data: { is_seen: true } });
    expect(statSync(file()).mode & 0o777).toBe(0o600);
    const again = await said("/first-guide", {
      method: "POST",
      body: { command_id: "cmd-first-2" },
    });
    expect(again).toMatchObject({ status: 200, data: { is_seen: true } });
    const other = await signedIn(await startPage(shop));
    const there = (await (await other("/api/v1/first-guide")).json()) as { data: unknown };
    expect(there.data).toEqual({ is_seen: true });
  }, 120_000);

  it("was seen when anything stands in the place of its mark, and nothing there is written over", async () => {
    const elsewhere = join(shop.at.home, "elsewhere");
    const others = [() => mkdirSync(file()), () => symlinkSync(elsewhere, file())];
    for (const [n, put] of others.entries()) {
      rmSync(file(), { recursive: true });
      put();
      const body = { command_id: `cmd-first-other-${n}` };
      const seen = await said("/first-guide", { method: "POST", body });
      expect(seen).toMatchObject({ status: 200, data: { is_seen: true } });
      expect(await said("/first-guide")).toMatchObject({ status: 200, data: { is_seen: true } });
    }
    expect(existsSync(elsewhere)).toBe(false);
  }, 120_000);
});

describe("the model servers that answer", () => {
  it("are asked once each without a key, and nothing is kept or chosen", async () => {
    const [good, locked, other] = await Promise.all([
      modelServer(200, JSON.stringify({ data: [{ id: "small-model" }, { id: "μοντέλο" }] })),
      modelServer(401, "{}"),
      modelServer(200, "<html>no model server</html>"),
    ]);
    const settings = join(shop.at.home, "config", "models.json");
    mkdirSync(join(shop.at.home, "config"), { recursive: true });
    writeFileSync(settings, JSON.stringify({ ask_ports: [good, locked, other] }), { mode: 0o600 });
    const before = readFileSync(settings, "utf8");
    expect(await said("/providers/answering")).toMatchObject({
      status: 200,
      data: {
        ports: [good, locked, other],
        servers: [
          { port: good, needs_key: false, models: ["small-model", "μοντέλο"] },
          { port: locked, needs_key: true, models: [] },
        ],
      },
    });
    expect(heard.map(({ port }) => port)).toEqual([good, locked, other]);
    expect(heard.every(({ url }) => url === "/v1/models")).toBe(true);
    expect(heard.every(({ authorization }) => authorization === undefined)).toBe(true);
    expect(readFileSync(settings, "utf8")).toBe(before);
  }, 120_000);

  it("give no name to the page that holds a stored secret", async () => {
    const word = ["korydallos", "7741", "amvrosia"].join("_");
    const port = await modelServer(200, JSON.stringify({ data: [{ id: `model-${word}` }] }));
    const settings = join(shop.at.home, "config", "models.json");
    writeFileSync(settings, JSON.stringify({ ask_ports: [port] }), { mode: 0o600 });
    const named = async () => JSON.stringify((await said("/providers/answering")).data);
    expect(await named()).toContain(`model-${word}`);
    const body = { command_id: "cmd-first-secret", name: "first_word", value: word };
    expect((await said("/secrets", { method: "POST", body })).status).toBe(200);
    expect(await named()).toContain("model-***");
    expect(await named()).not.toContain(word);
  }, 120_000);
});
