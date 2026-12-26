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

  it("the persona that a page was told it has written is the one in the file", async () => {
    const [first] = pages;
    if (first === undefined) throw new Error("there is no page");
    for (let round = 0; round < 25; round += 1) {
      const read = await first("/api/v1/soul");
      const { data } = (await read.json()) as { data: { revision: string | null } };
      const texts = [0, 1].map((page) => `πρόσωπο ${round} της σελίδας ${page}\n`);
      const said = await Promise.all(
        texts.map((text, page) =>
          send(page, "/soul", { expected_revision: data.revision, text }, "PUT"),
        ),
      );
      expect(said.map(({ status }) => status).sort()).toEqual([200, 409]);
      const winner = said.findIndex(({ status }) => status === 200);
      expect(readFileSync(join(shop.at.home, "SOUL.md"), "utf8")).toBe(texts[winner]);
    }
  }, 60_000);

  it("every provider that was written is in the file, and so is the model that the terminal chose", async () => {
    type Model = { id: string; context_window: number | null; max_output_tokens: number | null };
    type Provider = { id: string; dialect: string; base_url: string; models: Model[] };
    type Setup = { revision: string; default: string; providers: Provider[] };
    /** A page reads the whole file, adds one provider and sends all of it, as often as somebody was faster. */
    async function add(page: number, id: string): Promise<void> {
      const ask = pages[page];
      if (ask === undefined) throw new Error("there is no such page");
      for (;;) {
        const read = await ask("/api/v1/providers");
        const { data } = (await read.json()) as { data: Setup };
        const others = data.providers.map((one) => ({
          ...{ id: one.id, dialect: one.dialect, base_url: one.base_url, secret: null },
          models: one.models.map(({ id, context_window, max_output_tokens }) => ({
            ...{ id, context_window, max_output_tokens },
          })),
        }));
        const own = { id, dialect: "openai", base_url: "http://127.0.0.1:9/v1", secret: null };
        const said = await send(
          page,
          "/providers",
          {
            ...{ expected_revision: data.revision, default: data.default },
            providers: [...others, { ...own, models: [{ ...others[0]?.models[0], id: "m" }] }],
          },
          "PUT",
        );
        if (said.status === 200) return;
        expect(said).toMatchObject({ status: 409, error: { code: "ERR_STALE_BASE" } });
      }
    }
    const file = () =>
      JSON.parse(readFileSync(join(shop.at.home, "config/models.json"), "utf8")) as Setup;
    const ids = Array.from({ length: 12 }, (_, at) => `provider-${at}`);
    await Promise.all(ids.map((id, at) => add(at % 2, id)));
    expect(file().providers.map(({ id }) => id)).toEqual(expect.arrayContaining(ids));

    // The terminal chooses a model while the pages write. Who chose last is not known, but no provider goes by it.
    const more = ids.map((id) => `${id}-more`);
    const chosen = await Promise.all([
      ...more.map((id, at) => add(at % 2, id)),
      ...ids.map((id) => shop.cli(["models", "use", `${id}/m`])),
    ]);
    for (const said of chosen) if (said !== undefined) expect(said.exit, said.err).toBe(0);
    expect(file().providers.map(({ id }) => id)).toEqual(
      expect.arrayContaining(["replay", ...ids, ...more]),
    );
    expect(ids.map((id) => `${id}/m`)).toContain(file().default);
  }, 180_000);
});
