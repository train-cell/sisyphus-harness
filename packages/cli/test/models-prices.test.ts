/** `models prices FILE`: prices and windows out of a list that the person has fetched (f-more §10). The list has the form of models.dev as it was read on 2026-12-28. */
import { readFileSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { folderWith, removeFolders } from "../../importers/test/support/folder.ts";
import { kernelBinary, removeHomes } from "../../protocol/test/client/support/real-kernel.ts";
import { modelsIn } from "../src/models/settings.ts";
import { type Around, cli } from "./support/terminal.ts";

afterEach(() => {
  removeFolders();
  removeHomes();
});

const { PATH = "" } = process.env;
const old = {
  input_per_mtok: 3,
  cached_input_per_mtok: 0.3,
  output_per_mtok: 15,
  as_of: "2026-01-02",
};
const model = (id: string, more: object = {}) => ({
  ...{ id, context_window: 200_000, max_output_tokens: 8_192, price: old },
  ...more,
});
const provider = (id: string, base_url: string, ...models: object[]) => ({
  ...{ id, dialect: "openai", base_url, secret: `${id}-key`, models },
});
const listed = (
  id: string,
  cost: object | undefined,
  limit = { context: 200_000, output: 8_192 },
) => ({
  [id]: { id, name: id, limit, ...(cost === undefined ? {} : { cost }) },
});

function place(providers: readonly object[], list: unknown): Around & { readonly appHome: string } {
  const appHome = folderWith({
    "config/models.json": JSON.stringify({ default: null, providers }),
    "list.json": typeof list === "string" ? list : JSON.stringify(list),
  });
  // The day on which the person has fetched it.
  const day = new Date("2026-12-20T12:00:00Z");
  utimesSync(join(appHome, "list.json"), day, day);
  const env = { PATH, APP_HOME: appHome, HARNESS_KERNEL_BIN: kernelBinary() };
  return { appHome, cwd: appHome, env };
}
const textIn = (appHome: string) => readFileSync(join(appHome, "config", "models.json"), "utf8");
const modelIn = (appHome: string, id: string) =>
  modelsIn(textIn(appHome))
    .providers.flatMap(({ models }) => models)
    .find((one) => one.id === id);
const ask = (at: Around, ...words: string[]) =>
  cli(["models", "prices", "list.json", ...words], at);

describe("models prices", () => {
  it("shows what would change, and writes it after a yes with the day of the list", async () => {
    const at = place(
      [
        provider("openai", "https://api.openai.com/v1", model("a"), model("same")),
        provider("gemini", "https://generativelanguage.googleapis.com/v1beta/openai", model("g")),
      ],
      {
        openai: {
          models: {
            ...listed("a", { input: 2, output: 10, cache_read: 0.2 }),
            ...listed("same", { input: 3, output: 15, cache_read: 0.3 }),
          },
        },
        google: {
          models: listed("g", { input: 1, output: 4 }, { context: 1_000_000, output: 65_536 }),
        },
      },
    );
    const before = textIn(at.appHome);
    const no = await ask({ ...at, isTerminal: true, replies: [["? ", "n"]] });
    expect(no.exit).toBe(3);
    expect(no.err + no.out).toMatch(/openai\/a.*\$3 → \$2/s);
    expect(no.err + no.out).not.toContain("openai/same");
    expect(textIn(at.appHome)).toBe(before);

    const yes = await ask({ ...at, isTerminal: true, replies: [["? ", "y"]] });
    expect(yes.exit, yes.err).toBe(0);
    expect(modelIn(at.appHome, "a")).toMatchObject({
      context_window: 200_000,
      price: {
        ...{ input_per_mtok: 2, cached_input_per_mtok: 0.2, output_per_mtok: 10 },
        as_of: "2026-12-20",
      },
    });
    // A list without a price for the cache: it costs as much as the rest. And the window comes too.
    expect(modelIn(at.appHome, "g")).toMatchObject({
      ...{ context_window: 1_000_000, max_output_tokens: 65_536 },
      price: { cached_input_per_mtok: 1 },
    });
    // The price is the same, and so is its day.
    expect(modelIn(at.appHome, "same")?.price).toEqual(old);
    const again = await ask(at);
    expect([again.exit, again.out]).toEqual([0, expect.stringContaining("Nothing would change")]);
  });

  it("without a person writes only with --yes", async () => {
    const list = { openai: { models: listed("a", { input: 2, output: 10, cache_read: 0.2 }) } };
    const at = place([provider("openai", "https://api.openai.com/v1", model("a"))], list);
    const before = textIn(at.appHome);
    const asked = await ask(at, "--json");
    // One answer for a program, and no question into a stream that nobody reads.
    expect([asked.exit, asked.err]).toEqual([3, ""]);
    expect(asked.json()).toMatchObject({ written: false, changes: [{ model: "openai/a" }] });
    expect(textIn(at.appHome)).toBe(before);
    expect((await ask(at, "--yes")).exit).toBe(0);
    expect(modelIn(at.appHome, "a")?.price?.input_per_mtok).toBe(2);
  });

  it("takes the higher price when the window of the model reaches it, or no limit of money would hold", async () => {
    const cost = {
      ...{ input: 2, output: 10, cache_read: 0.2 },
      tiers: [{ input: 4, output: 15, cache_read: 0.4, tier: { type: "context", size: 272_000 } }],
    };
    const limit = { context: 1_050_000, output: 8_192 };
    const at = place(
      [provider("openai", "https://api.openai.com/v1", model("large"), model("small"))],
      {
        openai: {
          models: {
            ...listed("large", cost, limit),
            ...listed("small", cost, { context: 200_000, output: 8_192 }),
          },
        },
      },
    );
    const said = await ask(at, "--yes");
    expect(said.exit, said.err).toBe(0);
    expect(modelIn(at.appHome, "large")?.price?.input_per_mtok).toBe(4);
    expect(said.out + said.err).toMatch(/272,000/);
    expect(modelIn(at.appHome, "small")?.price?.input_per_mtok).toBe(2);
  });

  it("takes the price of thinking for an answer when it is the higher one, because both are counted as written", async () => {
    const thinks = { input: 0.4, output: 1.2, reasoning: 4, cache_read: 0.08 };
    const at = place([provider("openai", "https://api.openai.com/v1", model("a"), model("b"))], {
      openai: {
        models: { ...listed("a", thinks), ...listed("b", { ...thinks, reasoning: 1 }) },
      },
    });
    expect((await ask(at, "--yes")).exit).toBe(0);
    expect(modelIn(at.appHome, "a")?.price?.output_per_mtok).toBe(4);
    expect(modelIn(at.appHome, "b")?.price?.output_per_mtok).toBe(1.2);
  });

  it("writes no price of nothing over a price, and says which models it does not know", async () => {
    const own = provider("home", "http://127.0.0.1:1234/v1", model("local", { price: null }));
    const at = place(
      [provider("openai", "https://api.openai.com/v1", model("free"), model("gone")), own],
      { openai: { models: listed("free", { input: 0, output: 0 }) } },
    );
    const said = await ask(at, "--json", "--yes");
    expect(said.exit, said.err).toBe(0);
    expect(said.json()).toMatchObject({
      changes: [],
      left: [
        { model: "openai/free", why: expect.stringContaining("nothing") },
        { model: "openai/gone", why: expect.stringContaining("not in the list") },
      ],
    });
    expect(modelIn(at.appHome, "free")?.price).toEqual(old);
  });

  it("knows a provider of another name by its address", async () => {
    const at = place([provider("mine", "https://openrouter.ai/api/v1", model("x/y"))], {
      openrouter: {
        api: "https://openrouter.ai/api/v1",
        models: listed("x/y", { input: 5, output: 6, cache_read: 1 }),
      },
    });
    expect((await ask(at, "--yes")).exit).toBe(0);
    expect(modelIn(at.appHome, "x/y")?.price?.input_per_mtok).toBe(5);
    // And its name at another address is somebody else, whose prices nobody has said.
    const other = place(
      [provider("openrouter", "https://elsewhere.example/v1", model("x/y"))],
      JSON.parse(readFileSync(join(at.appHome, "list.json"), "utf8")),
    );
    const said = await ask(other, "--yes", "--json");
    expect(said.json()).toMatchObject({ changes: [], left: [{ model: "openrouter/x/y" }] });
    // A file of tomorrow, by a clock that goes ahead, makes no price of tomorrow.
    const later = new Date(Date.now() + 3 * 86_400_000);
    utimesSync(join(at.appHome, "list.json"), later, later);
    writeFileSync(
      join(at.appHome, "config", "models.json"),
      textIn(at.appHome).replace('"input_per_mtok": 5', '"input_per_mtok": 9'),
    );
    expect((await ask(at, "--yes")).exit).toBe(0);
    const price = modelIn(at.appHome, "x/y")?.price;
    expect(price?.input_per_mtok).toBe(5);
    expect(price?.as_of).toBe(new Date().toISOString().slice(0, 10));
  });

  it("refuses a file of another form, and numbers that are none", async () => {
    const providers = [provider("openai", "https://api.openai.com/v1", model("a"))];
    for (const list of ["no json", "[]", '{"openai":3}']) {
      const at = place(providers, list);
      const said = await ask(at, "--yes");
      expect([list, said.exit]).toEqual([list, 2]);
      expect(said.err).toContain("models.dev");
    }
    for (const cost of [
      { input: -1, output: 2 },
      { input: "2", output: 2 },
      { input: 1e9, output: 2 },
    ]) {
      const at = place(providers, { openai: { models: listed("a", cost) } });
      const said = await ask(at, "--yes", "--json");
      expect(said.json()).toMatchObject({ changes: [], left: [{ model: "openai/a" }] });
      expect(modelIn(at.appHome, "a")?.price).toEqual(old);
    }
    const at = place(providers, {});
    expect((await cli(["models", "prices", "none.json"], at)).exit).toBe(2);
    writeFileSync(join(at.appHome, "config", "models.json"), '{"default":null,"providers":[]}');
    const none = await ask(at);
    expect([none.exit, none.out]).toEqual([0, expect.stringContaining("No model")]);
  });
});
