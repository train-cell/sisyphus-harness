/** `models add` and `models check`: a provider on the internet is set up by hand, and a server here is asked what it can do (plan H8). */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { folderWith, removeFolders } from "../../importers/test/support/folder.ts";
import { kernelBinary, removeHomes } from "../../protocol/test/client/support/real-kernel.ts";
import {
  closePlayed,
  type Faults,
  KINDS,
  MODEL_ID,
  played,
} from "../../runtime/test/support/played-servers.ts";
import { modelsIn } from "../src/models/settings.ts";
import { type Around, cli } from "./support/terminal.ts";

afterEach(async () => {
  await closePlayed();
  removeFolders();
  removeHomes();
});

const { PATH = "" } = process.env;
const place = (files: Readonly<Record<string, string>> = {}): Around & { appHome: string } => {
  const appHome = folderWith(files);
  return { appHome, env: { PATH, APP_HOME: appHome, HARNESS_KERNEL_BIN: kernelBinary() } };
};
const setIn = (appHome: string) =>
  modelsIn(readFileSync(join(appHome, "config", "models.json"), "utf8"));
const today = () => new Date().toISOString().slice(0, 10);

describe("models add", () => {
  it("sets up each provider that the plan names, with the price that the owner says", async () => {
    const at = place();
    const rows = [
      ["openai", "https://api.openai.com/v1", "openai"],
      ["anthropic", "https://api.anthropic.com", "anthropic"],
      ["gemini", "https://generativelanguage.googleapis.com/v1beta/openai", "openai"],
      ["openrouter", "https://openrouter.ai/api/v1", "openai"],
    ] as const;
    for (const [id] of rows) {
      const said = await cli(["models", "add", id, "some/model", "--price", "2.50,0.25,15"], at);
      expect(said.exit, said.err).toBe(0);
      expect(said.out).toContain(`key set ${id}-key`);
      expect(said.out).toContain(`models use ${id}/some/model`);
    }
    const { default: chosen, providers } = setIn(at.appHome);
    // Nothing is chosen for the person.
    expect(chosen).toBeNull();
    expect(providers.map((one) => [one.id, one.base_url, one.dialect])).toEqual(rows);
    expect(providers[0]).toMatchObject({
      secret: "openai-key",
      models: [
        {
          id: "some/model",
          context_window: null,
          price: {
            input_per_mtok: 2.5,
            cached_input_per_mtok: 0.25,
            output_per_mtok: 15,
            as_of: today(),
          },
        },
      ],
    });
  });

  it("says that no money is allowed yet, until the owner allows some", async () => {
    const words = ["models", "add", "openai", "m", "--price", "1,1,2"];
    const without = await cli(words, place());
    expect(without.exit, without.err).toBe(0);
    expect(without.out).toContain("It cannot work yet");
    expect(without.out).toContain("config/limits.json");
    const limits = JSON.stringify({ day: { max_cost_usd: 5 } });
    const allowed = await cli(words, place({ "config/limits.json": limits }));
    expect(allowed.out).not.toContain("It cannot work yet");
  });

  it("changes a model that is there, and keeps what was not said again", async () => {
    const at = place();
    await cli(
      [
        "models",
        "add",
        "openai",
        "m",
        "--price",
        "1,1,2",
        "--window",
        "200000",
        "--answer",
        "9000",
      ],
      at,
    );
    await cli(["models", "add", "openai", "other", "--price", "3,3,4"], at);
    const said = await cli(["models", "add", "openai", "m", "--window", "100000", "--json"], at);
    expect(said.json()).toMatchObject({ has_key: false, default: null });
    const [openai] = setIn(at.appHome).providers;
    expect(openai?.models.map(({ id }) => id)).toEqual(["m", "other"]);
    expect(openai?.models[0]).toMatchObject({
      context_window: 100_000,
      max_output_tokens: 9_000,
      price: { input_per_mtok: 1, output_per_mtok: 2 },
    });
  });

  it("takes a server that has no name here, and one on this computer without a price", async () => {
    const at = place();
    const far = [
      "--address",
      "https://models.example/v1",
      "--form",
      "anthropic",
      "--key",
      "office",
    ];
    await cli(["models", "add", "office", "big", ...far, "--price", "1,1,4"], at);
    const near = await cli(
      ["models", "add", "mine", "small", "--address", "http://127.0.0.1:9/v1"],
      at,
    );
    expect(near.exit, near.err).toBe(0);
    expect(near.out).not.toContain("not on this computer");
    expect(setIn(at.appHome).providers).toMatchObject([
      { id: "office", dialect: "anthropic", secret: "office" },
      { id: "mine", dialect: "openai", secret: null, models: [{ id: "small", price: null }] },
    ]);
  });

  const far = ["models", "add", "openai", "m"];
  const at = ["--address", "https://models.example/v1"];
  it.each([
    ["no price for a model far away", far, "platform.openai.com/docs/pricing"],
    ["two numbers", [...far, "--price", "1,2"], "three numbers"],
    ["a price below nothing", [...far, "--price", "1,1,-2"], "three numbers"],
    ["a name that nobody knows", ["models", "add", "office", "m"], "--address"],
    ["a known name at another address", [...far, "--price", "1,1,2", ...at], "another name"],
    ["a form that nobody speaks", ["models", "add", "o", "m", ...at, "--form", "x"], "--form"],
    ["a known name in another form", [...far, "--price", "1,1,2", "--form", "anthropic"], "form"],
    [
      "an address without protection",
      ["models", "add", "o", "m", "--price", "1,1,2", "--address", "http://models.example/v1"],
      "https",
    ],
    ["no window at all", [...far, "--price", "1,1,2", "--window", "0"], "more than 0"],
  ])("refuses %s, and writes nothing", async (_title, words, says) => {
    const home = place();
    const said = await cli(words, home);
    expect(said.exit).toBe(2);
    expect(said.err).toContain(says);
    expect(() => setIn(home.appHome)).toThrow("ENOENT");
  });
});

describe("models check", () => {
  const [ollama] = KINDS;
  if (ollama === undefined) throw new Error("no kind of server is there");
  const around = async (faults: Faults = {}, more: object = {}) => {
    const server = await played(ollama, faults);
    const provider = {
      ...{ id: "near", dialect: "openai", base_url: server.url, models: [{ id: MODEL_ID }] },
      ...more,
    };
    const text = JSON.stringify({ default: `near/${MODEL_ID}`, providers: [provider] });
    return { server, at: place({ "config/models.json": text }) };
  };

  it("says of a server that does all of it that the model can work here", async () => {
    const { at } = await around();
    const said = await cli(["models", "check"], at);
    expect(said.exit, said.err).toBe(0);
    expect(said.out.match(/^✓ /gm)).toHaveLength(9);
    expect(said.out).toContain(`near/${MODEL_ID} can work here`);
  });

  it("does not say that a model can work which has called no tool", async () => {
    const { at } = await around({ calls: "never" });
    const said = await cli(["models", "check"], at);
    expect(said.exit).toBe(1);
    expect(said.out).not.toContain("can work here");
    expect(said.out).toContain("has called no tool");
    const { works } = (await cli(["models", "check", "--json"], at)).json() as { works: boolean };
    expect(works).toBe(false);
  });

  it("ends with 1 and says what is wrong when a run would go wrong with it", async () => {
    const { at } = await around({ calls: "refused" });
    const said = await cli(["models", "check", `near/${MODEL_ID}`, "--json"], at);
    expect(said.exit).toBe(1);
    expect(said.json()).toMatchObject({
      works: false,
      findings: expect.arrayContaining([
        { check: "call", outcome: "fault", detail: expect.stringContaining("support tools") },
      ]),
    });
  });

  it("asks nobody who could cost money: no server far away, and none that wants a key", async () => {
    const { server, at } = await around({}, { secret: "a-key" });
    const said = await cli(["models", "check"], at);
    expect(said.exit).toBe(2);
    expect(said.err).toContain("wants a key");
    expect(server.bodies).toEqual([]);
    const price = {
      input_per_mtok: 1,
      cached_input_per_mtok: 1,
      output_per_mtok: 1,
      as_of: "2026-01-01",
    };
    const far = await around(
      {},
      { base_url: "https://models.example/v1", models: [{ id: MODEL_ID, price }] },
    );
    const other = await cli(["models", "check"], far.at);
    expect(other.exit).toBe(2);
    expect(other.err).toContain("not on this computer");
  });
});
