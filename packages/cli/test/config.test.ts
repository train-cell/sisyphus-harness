/** `config`: every setting in one list, by words, with its value, where it comes from and what changes it (plan §14, H12). */
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { closeReplays, says, text } from "../../runtime/test/support/replay.ts";
import { KNOWN_FLAGS } from "../src/work/flags.ts";
import { Workshop } from "./support/workshop.ts";
import { Opened } from "./tui/support/desk.ts";

interface Setting {
  readonly key: string;
  readonly value: unknown;
  readonly from: string;
  readonly change: string | null;
}
let shop: Workshop;
const open: Opened[] = [];
beforeAll(async () => {
  shop = await Workshop.open();
  await shop.scene([says(text("Ναι."))]);
});
afterEach(async () => {
  for (const { desk, kernel } of open.splice(0)) {
    await desk.close(5_000);
    await kernel.close();
  }
  await closeReplays();
});
afterAll(() => shop.close());

const file = (name: string) => join(shop.at.home, "config", name);
const written = (name: string, content: string) => {
  mkdirSync(join(shop.at.home, "config"), { recursive: true });
  writeFileSync(file(name), content, { mode: 0o600 });
};
async function settings(...words: string[]): Promise<Setting[]> {
  const said = await shop.cli(["config", ...words, "--json"]);
  expect(said.exit, said.err).toBe(0);
  return (said.json() as { settings: Setting[] }).settings;
}
const one = (all: readonly Setting[], key: string) => all.find((found) => found.key === key);

describe("the list of the settings", () => {
  it("has every switch, the model, the limits, the interface and the files, each with where it comes from", async () => {
    written("terminal.json", JSON.stringify({ mouse: false }));
    written("limits.json", JSON.stringify({ day: { max_cost_usd: 5 } }));
    try {
      const all = await settings();
      const keys = new Set(all.map(({ key }) => key));
      expect(KNOWN_FLAGS.filter(({ flag_id }) => !keys.has(flag_id))).toEqual([]);
      expect(all).toHaveLength(keys.size);
      const {
        key: _key,
        what: _what,
        ...mouse
      } = one(all, "terminal.mouse") as never as {
        key: string;
        what: string;
      };
      expect(mouse).toEqual({ value: false, from: "config/terminal.json", change: null });
      expect(one(all, "terminal.banner")).toMatchObject({ value: true, from: "default" });
      expect(one(all, "limits.day.max_cost_usd")).toMatchObject({
        value: 5,
        from: "config/limits.json",
      });
      expect(one(all, "limits.month.max_tokens")).toMatchObject({ value: null, from: "default" });
      expect(one(all, "models.default")).toMatchObject({ from: "config/models.json" });
      expect(one(all, "search")).toMatchObject({ value: null, from: "default" });
    } finally {
      rmSync(file("terminal.json"));
      rmSync(file("limits.json"));
    }
  });

  it("is searched by words, without a look at capitals and accents, in the name and in what it does", async () => {
    const found = await settings("COMMANDS", "folders");
    expect(found.map(({ key }) => key)).toEqual(["sandbox"]);
    expect(await settings("ΤΙΠΟΤΑ", "τέτοιο")).toEqual([]);
    const said = await shop.cli(["config", "τέτοιο"]);
    expect([said.exit, said.out.includes("no setting has the words")]).toEqual([0, true]);
  });

  it("never shows what is in a file that can have an address or the name of a key", async () => {
    written(
      "search.json",
      JSON.stringify({ service: "https://eleni.example.com", secret: "eleni-key" }),
    );
    try {
      const said = await shop.cli(["config", "search"]);
      expect(said.out).toContain("search = set");
      expect(said.out).toContain("config/search.json");
      expect(`${said.out}${JSON.stringify(await settings())}`).not.toMatch(/eleni/);
    } finally {
      rmSync(file("search.json"));
    }
  });

  it("fits a narrow terminal, and says how each one that was found changes", async () => {
    const said = await shop.cli(["config", "mouse", "--plain"], { columns: 40 });
    expect(said.out).toContain("terminal.mouse = on");
    expect(said.out.replace(/\s+/g, " ")).toContain("change: by hand in config/terminal.json");
    for (const line of said.out.split("\n")) expect([...line].length).toBeLessThanOrEqual(40);
  });
});

describe("a change of a setting", () => {
  it("goes the way of the command that is there for it, and for a file it says which one", async () => {
    const [flag] = KNOWN_FLAGS.filter(({ off }) => off.kind === "switch");
    const id = flag?.flag_id ?? "";
    const on = await shop.cli(["config", "set", id, "on"]);
    expect([on.exit, on.err]).toEqual([0, ""]);
    expect(one(await settings(id), id)).toMatchObject({ value: true, from: "switches" });
    expect((await shop.cli(["config", "set", id, "maybe"])).exit).toBe(2);
    expect((await shop.cli(["config", "set", id, "off"])).exit).toBe(0);
    const model = await shop.cli(["config", "set", "models.default", "replay/no-such-model"]);
    expect(model.exit).toBe(2);
    const hand = await shop.cli(["config", "set", "terminal.mouse", "off"]);
    expect([hand.exit, hand.err.includes("config/terminal.json")]).toEqual([2, true]);
    const limit = await shop.cli(["config", "set", "limits.day.max_cost_usd", "100"]);
    expect([limit.exit, limit.err.includes("config/limits.json")]).toEqual([2, true]);
    expect((await shop.cli(["config", "set", "no.such", "1"])).exit).toBe(2);
  });

  it("is a page on the screen too", async () => {
    const at = new Opened(shop);
    open.push(at);
    await at.desk.open();
    await at.desk.submit("/config mouse");
    expect(at.of("page").at(-1)?.text).toContain("terminal.mouse = on");
  });
});
