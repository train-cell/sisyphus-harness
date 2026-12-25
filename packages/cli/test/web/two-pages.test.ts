/**
 * Two pages and the terminal change what the person has set up at the same moment: real programs on one app home. Whoever hears that
 * something was written finds it there afterwards, and nobody takes the place of somebody else without a word.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { says, text } from "../../../runtime/test/support/replay.ts";
import { signedIn, startPage, stopPages } from "../support/web-page.ts";
import { Workshop } from "../support/workshop.ts";

let shop: Workshop;
let pages: Awaited<ReturnType<typeof signedIn>>[];

beforeAll(async () => {
  shop = await Workshop.open({ keepsSecrets: true });
  await shop.scene([says(text("Έτοιμο."))]);
  pages = await Promise.all([1, 2].map(async () => signedIn(await startPage(shop))));
}, 120_000);

afterAll(async () => {
  await stopPages();
  await shop.close();
});

let commands = 0;
interface Said {
  readonly status: number;
  readonly data: { readonly value?: string };
  readonly error?: { readonly code: string };
}
async function send(page: number, path: string, body: object, method = "POST"): Promise<Said> {
  const ask = pages[page];
  if (ask === undefined) throw new Error("there is no such page");
  const command_id = `cmd-pages-${++commands}`;
  const response = await ask(`/api/v1${path}`, { method, body: { command_id, ...body } });
  return { status: response.status, ...((await response.json()) as Omit<Said, "status">) };
}
const senders = async () => {
  const { hooks } = JSON.parse((await shop.cli(["gateway", "hooks", "--json"])).out) as {
    hooks: { name: string; event: string; has_secret: boolean }[];
  };
  return hooks;
};

describe("two pages and the terminal at once", () => {
  it("every sender that was set up is in the file, and has its secret", async () => {
    const names = Array.from({ length: 12 }, (_, at) => `sender-${at}`);
    const inPages = names.map((name, at) => send(at % 2, "/webhooks", { name, event: "push" }));
    const inTerminal = ["one", "two"].map((name) =>
      shop.cli(["gateway", "hook", name, "--event", "push", "--new-secret", "--json"]),
    );
    expect((await Promise.all(inPages)).map(({ status }) => status)).toEqual(names.map(() => 201));
    expect((await Promise.all(inTerminal)).map(({ exit }) => exit)).toEqual([0, 0]);
    const listed = await senders();
    expect(listed.map(({ name }) => name).sort()).toEqual([...names, "one", "two"].sort());
    expect(listed.every(({ has_secret }) => has_secret)).toBe(true);
    // The same holds for those that go while others come.
    const mixed = names.map((name, at) =>
      at < 6
        ? send(at % 2, "/webhooks", { name }, "DELETE")
        : send(at % 2, "/webhooks", { name: `new-${at}`, event: "push" }),
    );
    for (const { status } of await Promise.all(mixed)) expect([200, 201]).toContain(status);
    const left = [...names.slice(6), ...names.slice(6).map((_, at) => `new-${at + 6}`)];
    expect((await senders()).map(({ name }) => name).sort()).toEqual(
      [...left, "one", "two"].sort(),
    );
  }, 180_000);

  it("a name that is taken is refused, so the secret that the first page has shown still counts", async () => {
    const both = await Promise.all(
      [0, 1].map((page) => send(page, "/webhooks", { name: "forge", event: `event_${page}` })),
    );
    expect(both.map(({ status }) => status).sort()).toEqual([201, 409]);
    const first = both.findIndex(({ status }) => status === 201);
    expect(both[1 - first]).toMatchObject({ error: { code: "ERR_EXISTS" } });
    const eventOf = async () => (await senders()).find(({ name }) => name === "forge")?.event;
    expect(await eventOf()).toBe(`event_${first}`);
    // Who wants another secret for it says so.
    const again = { name: "forge", event: "other", replaces: true };
    expect(await send(1, "/webhooks", again)).toMatchObject({ status: 201 });
    expect(await eventOf()).toBe("other");
  }, 120_000);

  it("every server of MCP tools that was written is in the file", async () => {
    const settings = { command: "server" };
    const names = Array.from({ length: 12 }, (_, at) => `tools-${at}`);
    const said = await Promise.all(
      names.map((name, at) => send(at % 2, "/mcp", { name, settings })),
    );
    expect(said.map(({ status }) => status)).toEqual(names.map(() => 201));
    const file = readFileSync(join(shop.at.home, "config/mcp.json"), "utf8");
    const { mcpServers } = JSON.parse(file) as { mcpServers: object };
    expect(Object.keys(mcpServers).sort()).toEqual(names.sort());
  }, 120_000);
});
