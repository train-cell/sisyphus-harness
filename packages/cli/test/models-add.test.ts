/** `models add` and `models check`: a provider on the internet is set up by hand, and a server here is asked what it can do (plan H8). */
import { spawn } from "node:child_process";
import { once } from "node:events";
import { readFileSync } from "node:fs";
import { createServer, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { BRAND, KernelClient } from "@harness/protocol";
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
import { responsesFront } from "../../runtime/test/support/responses-front.ts";
import { modelsIn, readModels } from "../src/models/settings.ts";
import { throughKernel } from "../src/work/kernel-check.ts";
import { chooseModel, meet } from "../src/work/provider.ts";
import { type Around, cli } from "./support/terminal.ts";

const slowOnes: Server[] = [];

afterEach(async () => {
  await closePlayed();
  for (const server of slowOnes.splice(0)) server.close().closeAllConnections();
  removeFolders();
  removeHomes();
});

const PROGRAM = join(import.meta.dirname, "../src/bin.ts");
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
        "--picture",
        "1600",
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
      most_tokens_per_picture: 1_600,
      price: { input_per_mtok: 1, output_per_mtok: 2 },
    });
    expect(openai?.models[1]?.most_tokens_per_picture).toBeNull();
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

  // The second form of OpenAI, `/v1/responses`, is a form of its own, and some of its models take tools only there.
  it("sets up the second form of OpenAI under its name, with the key of OpenAI, and says so", async () => {
    const at = place();
    const said = await cli(
      ["models", "add", "openai", "some/model", "--price", "2.50,0.25,15", "--form", "responses"],
      at,
    );
    expect(said.exit, said.err).toBe(0);
    expect(said.out).toContain("key set openai-key");
    expect(setIn(at.appHome).providers).toMatchObject([
      {
        id: "openai",
        dialect: "openai-responses",
        base_url: "https://api.openai.com/v1",
        secret: "openai-key",
        models: [{ id: "some/model" }],
      },
    ]);
  });

  it("keeps the form of a name that is set up when none is asked, and keeps the thinking levels of both forms", async () => {
    const at = place();
    await cli(["models", "add", "openai", "m", "--price", "1,1,2", "--form", "responses"], at);
    const more = await cli(
      ["models", "add", "openai", "m2", "--price", "1,1,2", "--efforts", "none,high"],
      at,
    );
    expect(more.exit, more.err).toBe(0);
    const [openai] = setIn(at.appHome).providers;
    expect(openai?.dialect).toBe("openai-responses");
    expect(openai?.models[1]?.efforts).toEqual(["none", "high"]);
  });

  it("does not turn a name that is set up in one form into the other, and names a name of its own for it", async () => {
    const at = place();
    await cli(["models", "add", "openai", "m", "--price", "1,1,2"], at);
    const said = await cli(
      ["models", "add", "openai", "m2", "--price", "1,1,2", "--form", "responses"],
      at,
    );
    expect(said.exit).toBe(2);
    expect(said.err).toContain("speaks the form of openai");
    expect(said.err).toContain("models add openai-responses MODEL");
    expect(said.err).toContain("--address https://api.openai.com/v1");
    expect(said.err).toContain("--key openai-key");
    expect(setIn(at.appHome).providers.map(({ dialect }) => dialect)).toEqual(["openai"]);
  });

  it.each([
    ["gemini", "openai"],
    ["anthropic", "anthropic"],
  ])("keeps refusing the form of responses for %s, and writes nothing", async (id, form) => {
    const at = place();
    const said = await cli(
      ["models", "add", id, "m", "--price", "1,1,2", "--form", "responses"],
      at,
    );
    expect(said.exit).toBe(2);
    expect(said.err).toContain(`${id} speaks the form of ${form}`);
    expect(said.err).not.toContain("models add");
    expect(() => setIn(at.appHome)).toThrow("ENOENT");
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
    ["a picture for nothing", [...far, "--price", "1,1,2", "--picture", "0"], "more than 0"],
  ])("refuses %s, and writes nothing", async (_title, words, says) => {
    const home = place();
    const said = await cli(words, home);
    expect(said.exit).toBe(2);
    expect(said.err).toContain(says);
    expect(() => setIn(home.appHome)).toThrow("ENOENT");
  });

  // Made up at run time, in the forms that providers give out. The first two are good names for a file.
  const KEYS = [
    ["a key of OpenRouter", `sk-or-v1-${"3f7a90b1c2d4e5f6".repeat(4)}`],
    ["a key without a mark", "3f7a90b1c2d4e5f6".repeat(2)],
    ["a key with capitals", `sk-${"aB3".repeat(12)}`],
    ["a name that is longer than the kernel takes", "office-key-".repeat(6)],
  ] as const;
  it.each(KEYS)("does not keep %s as a name, and does not repeat it", async (_title, key) => {
    const home = place();
    const said = await cli([...far, "--price", "1,1,2", "--key", key], home);
    expect(said.exit).toBe(2);
    expect(said.err).toContain("never the key itself");
    expect(said.out + said.err).not.toContain(key);
    expect(() => setIn(home.appHome)).toThrow("ENOENT");
    const words = ["models", "add", key, "m", "--address", "http://127.0.0.1:9/v1"];
    const named = await cli(words, home);
    expect([named.exit, (named.out + named.err).includes(key)]).toEqual([2, false]);
    const set = await cli(["key", "set", key], { ...home, input: "x" });
    expect([set.exit, (set.out + set.err).includes(key)]).toEqual([2, false]);
  });

  it.each([
    ["a query", "https://models.example/v1?key=geheim"],
    ["a password", `https://${["me", "geheim"].join(":")}@models.example/v1`],
    ["no protocol", "geheim.example/v1"],
  ])(
    "refuses an address with %s before anything else, and does not repeat it",
    async (_title, address) => {
      for (const id of ["openai", "office"]) {
        const home = place();
        const said = await cli(["models", "add", id, "m", "--address", address], home);
        expect(said.exit).toBe(2);
        expect(said.err).toContain("--address");
        expect(said.err).not.toContain("geheim");
        expect(() => setIn(home.appHome)).toThrow("ENOENT");
      }
    },
  );

  it("knows an address again however it is written", async () => {
    const home = place();
    const add = (id: string, model: string, address: string) =>
      cli(["models", "add", id, model, "--price", "1,1,2", "--address", address], home);
    for (const [id, model, address] of [
      ["office", "a", "https://Models.Example:443/v1/"],
      ["office", "b", "https://Models.Example:443/v1/"],
      ["openai", "c", "https://API.OpenAI.com/v1/"],
    ] as const) {
      const said = await add(id, model, address);
      expect(said.exit, said.err).toBe(0);
    }
    expect((await add("office", "d", "https://models.example/v2")).exit).toBe(2);
    const { providers } = setIn(home.appHome);
    expect(providers.map(({ base_url, models }) => [base_url, models.length])).toEqual([
      ["https://models.example/v1", 2],
      ["https://api.openai.com/v1", 1],
    ]);
  });

  it("says which names a provider can have, and takes a Greek name of a model", async () => {
    const home = place();
    for (const id of ["γραφείο", "OpenAI"]) {
      const said = await cli(["models", "add", id, "m", "--price", "1,1,2", ...at], home);
      expect(said.exit).toBe(2);
      expect(said.err).toContain("letters from a to z");
    }
    const said = await cli(["models", "add", "o", "μοντέλο", "--price", "1,1,2", ...at], home);
    expect(said.exit, said.err).toBe(0);
    expect(said.out).toContain("models use o/μοντέλο");
  });

  it("asks for money when the model costs some, wherever it is, and not for a free one", async () => {
    const free = await cli(["models", "add", "openrouter", "x:free", "--price", "0,0,0"], place());
    expect(free.out).toContain("$0 in");
    expect(free.out).not.toContain("It cannot work yet");
    const here = ["--address", "http://127.0.0.1:9/v1"];
    const near = await cli(["models", "add", "proxy", "m", "--price", "1,1,2", ...here], place());
    expect(near.out).toContain("It cannot work yet");
  });

  it("keeps all that somebody has written by hand", async () => {
    const price = { input_per_mtok: 1, cached_input_per_mtok: 1, output_per_mtok: 1 };
    const small = {
      ...{ id: "small", context_window: 8_192, max_output_tokens: null },
      ...{ most_tokens_per_picture: 900, efforts: ["none", "high"], price: null },
    };
    const big = {
      ...small,
      id: "big",
      efforts: ["low", "max"],
      price: { ...price, as_of: "2026-01-01" },
    };
    const before = {
      default: "near/small",
      providers: [
        {
          ...{ id: "near", dialect: "openai", base_url: "http://127.0.0.1:9/v1", secret: null },
          models: [small],
        },
        {
          ...{ id: "office", dialect: "anthropic", base_url: "https://models.example" },
          ...{ secret: "a-name", models: [big] },
        },
      ],
      routing: {
        ...{ models: ["near/small", "office/big"], local_only: false, prefer: "thorough" },
        ...{ planner: "office/big", reviewer: null },
      },
      ask_ports: [9_999],
    };
    const home = place({ "config/models.json": JSON.stringify(before) });
    const said = await cli([...far, "--price", "1,1,2"], home);
    expect(said.exit, said.err).toBe(0);
    // The file itself, so that nothing stands in it that nobody has asked for.
    const text = readFileSync(join(home.appHome, "config/models.json"), "utf8");
    const { providers, ...rest } = JSON.parse(text) as typeof before;
    expect({ ...rest, providers: providers.slice(0, 2) }).toEqual(before);
    expect(providers.map(({ id }) => id)).toEqual(["near", "office", "openai"]);
  });

  it("loses nothing when several are added at the same moment", async () => {
    const home = place();
    const { HOME = "", TMPDIR = "" } = process.env;
    const names = ["a", "b", "c", "d"];
    const codes = await Promise.all(
      names.map(async (name) => {
        const words = ["models", "add", "openai", name, "--price", "1,1,2"];
        const env = { ...home.env, HOME, TMPDIR };
        const child = spawn(process.execPath, [PROGRAM, ...words], { env, stdio: "ignore" });
        const [code] = await once(child, "close");
        return code;
      }),
    );
    expect(codes).toEqual([0, 0, 0, 0]);
    const [openai] = setIn(home.appHome).providers;
    expect(openai?.models.map(({ id }) => id).sort()).toEqual(names);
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

  it.each([
    ["by itself", undefined, 9],
    // The ninth is about a name that no model has, and such a name never leaves the kernel.
    ["through the kernel, when it wants a key", ["sk", "front", "y3".repeat(12)].join("-"), 8],
  ])(
    "asks a server in the second form of OpenAI from its set-up to the end: %s",
    async (_, key, good) => {
      const behind = await played(ollama, key === undefined ? {} : { key });
      const front = await responsesFront(behind.url);
      try {
        const at = place();
        const add = ["models", "add", "near", MODEL_ID, "--address", front.url];
        const named = key === undefined ? [] : ["--key", "a-key"];
        const added = await cli([...add, "--form", "responses", ...named], at);
        expect(added.exit, added.err).toBe(0);
        if (key !== undefined)
          expect((await cli(["key", "set", "a-key"], { ...at, input: key })).exit).toBe(0);
        expect((await cli(["models", "use", `near/${MODEL_ID}`], at)).exit).toBe(0);
        const said = await cli(["models", "check"], at);
        expect(said.exit, `${said.out}${said.err}`).toBe(0);
        expect(said.out.match(/^✓ /gm), said.out).toHaveLength(good);
        expect(said.out).toContain(`near/${MODEL_ID} can work here`);
        expect(front.bodies.length).toBeGreaterThan(6);
        expect(front.bodies.every(({ store }) => store === false)).toBe(true);
      } finally {
        await front.close();
      }
    },
  );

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

  // Many servers on a computer want a key, although nothing they do costs money (seen on 2026-12-27 with oMLX).
  it("asks a server here that wants a key through the kernel, in a run that says what it was", async () => {
    const key = ["sk", "played", "x7".repeat(12)].join("-");
    const { server, at } = await around({ key }, { secret: "a-key" });
    expect((await cli(["key", "set", "a-key"], { ...at, input: key })).exit).toBe(0);
    const said = await cli(["models", "check"], at);
    expect(said.exit, `${said.out}${said.err}`).toBe(0);
    // The ninth is about a name that no model has, and such a name never leaves the kernel.
    expect(said.out.match(/^✓ /gm), said.out).toHaveLength(8);
    expect(said.out).toContain("· the kernel sends only the names that you have set up");
    // Such a server can pass the words on to somebody who takes money, and only the person knows that.
    expect(said.err).toContain("models add near");
    expect(said.err).toContain("--price");
    expect(server.bodies.every((sent) => sent.model === MODEL_ID)).toBe(true);
    expect(said.out).toContain(`near/${MODEL_ID} can work here`);
    expect(server.bodies.length).toBeGreaterThan(6);
    expect(`${said.out}${said.err}`).not.toContain(key);

    const system = await KernelClient.connect({ appHome: at.appHome, as: "system" });
    try {
      const { runs } = await system.call("run.list", {});
      expect(runs.map(({ state, goal }) => [state, goal])).toEqual([
        ["succeeded", expect.stringContaining(`near/${MODEL_ID}`)],
      ]);
      const { events } = await system.call("run.events", {
        run_id: runs[0]?.run_id ?? "",
        after_seq: 0,
      });
      expect(JSON.stringify(events)).not.toContain(key);
    } finally {
      system.close();
    }
  });

  it("leads from a found server that wants a key to a model that works, with what it reads at once", async () => {
    const key = ["sk", "played", "y3".repeat(12)].join("-");
    const server = await played(ollama, { key, window: 262_144 });
    const at = place({ "config/models.json": JSON.stringify({ default: null, providers: [] }) });
    const { port } = new URL(server.url);
    const found = await cli(["models", "find", port], at);
    expect(found.exit, found.err).toBe(0);
    expect(server.bodies).toEqual([]);
    // Whoever types what stands there, with the name of the model, comes to the end.
    const typed = new RegExp(`(?<=^\\s*${BRAND.command} ).*`, "gm");
    const steps = found.out.match(typed) ?? [];
    expect(steps).toHaveLength(3);
    const words = steps.map((step) =>
      step
        .replace(/ {2,}.*$/, "")
        .replace("MODEL", MODEL_ID)
        .split(" "),
    );
    for (const step of words)
      expect((await cli(step, { ...at, input: key })).exit, step.join(" ")).toBe(0);
    const checked = await cli(["models", "check"], at);
    expect(checked.exit, checked.out).toBe(0);
    // Nobody has written down how much it reads, so a run would give it an eighth of that.
    const more = `models add local-${port} ${MODEL_ID} --window 262144`;
    expect(checked.out).toContain("262,144 tokens at once");
    expect(checked.out).toContain(more);
    expect((await cli(more.split(" "), at)).exit).toBe(0);
    expect((await cli(["models", "check"], at)).out).not.toContain("--window");
  });

  it("says of a key that is wrong what the server has said, and leaves no run open", async () => {
    const { at } = await around({ key: "another" }, { secret: "a-key" });
    await cli(["key", "set", "a-key"], { ...at, input: "wrong-key" });
    const said = await cli(["models", "check"], at);
    expect(said.exit).toBe(1);
    expect(said.out).toContain("401");
    expect(said.out).not.toContain("wrong-key");
    const system = await KernelClient.connect({ appHome: at.appHome, as: "system" });
    try {
      const { runs } = await system.call("run.list", {});
      expect(runs.map(({ state }) => state)).toEqual(["succeeded"]);
    } finally {
      system.close();
    }
  });

  // Some servers put the key that they refuse into their words.
  it("does not show a key that the server says again when it refuses", async () => {
    const key = ["sk", "played", "z9".repeat(12)].join("-");
    const refuses = { status: 400, body: { error: { message: `not with ${key} at this hour` } } };
    const { at } = await around({ key, instead: () => refuses }, { secret: "a-key" });
    expect((await cli(["key", "set", "a-key"], { ...at, input: key })).exit).toBe(0);
    const said = await cli(["models", "check"], at);
    expect(said.exit).toBe(1);
    // Its other words are there, so the person knows what is wrong.
    expect(said.out).toMatch(/not with .* at this hour/);
    const system = await KernelClient.connect({ appHome: at.appHome, as: "system" });
    try {
      const { runs } = await system.call("run.list", {});
      const run_id = runs[0]?.run_id ?? "";
      const { events } = await system.call("run.events", { run_id, after_seq: 0 });
      expect(events.length).toBeGreaterThan(0);
      const all = `${said.out}${said.err}${JSON.stringify(events)}`;
      expect(all.includes(key), "the key is in what it says or in the record").toBe(false);
    } finally {
      system.close();
    }
  });

  /** stands in: the played servers answer at once, and this one lets everybody wait, as one that loads a large model does. */
  const slow = async () => {
    const waiting: ServerResponse[] = [];
    const server = createServer((request, response) => {
      if (request.method === "GET") response.end(JSON.stringify({ data: [{ id: MODEL_ID }] }));
      else waiting.push(response);
    });
    slowOnes.push(server);
    await once(server.listen(0, "127.0.0.1"), "listening");
    const { port } = server.address() as AddressInfo;
    const provider = {
      ...{ id: "near", dialect: "openai", base_url: `http://127.0.0.1:${port}/v1` },
      ...{ secret: "a-key", models: [{ id: MODEL_ID }] },
    };
    const text = JSON.stringify({ default: `near/${MODEL_ID}`, providers: [provider] });
    const at = place({ "config/models.json": text });
    expect((await cli(["key", "set", "a-key"], { ...at, input: "some-key" })).exit).toBe(0);
    return { at, waiting };
  };
  const statesIn = async (appHome: string) => {
    const system = await KernelClient.connect({ appHome, as: "system" });
    try {
      const { runs } = await system.call("run.list", {});
      return runs.map(({ state }) => state);
    } finally {
      system.close();
    }
  };

  it("leaves no run and no request open when somebody stops it in the middle", async () => {
    const { at, waiting } = await slow();
    const stop = new AbortController();
    const said = cli(["models", "check"], { ...at, interrupted: stop.signal });
    await expect.poll(() => waiting.length).toBe(1);
    const gone = once(waiting[0] as ServerResponse, "close");
    stop.abort();
    expect((await said).exit).toBe(130);
    await gone;
    expect(await statesIn(at.appHome)).toEqual(["cancelled"]);
  });

  it("closes the run of a check that was killed, and not the one of a check that is at work", async () => {
    const { at, waiting } = await slow();
    const { HOME = "", TMPDIR = "" } = process.env;
    const begin = () =>
      spawn(process.execPath, [PROGRAM, "models", "check"], {
        env: { ...at.env, HOME, TMPDIR },
        stdio: "ignore",
      });
    const killed = begin();
    await expect.poll(() => waiting.length).toBe(1);
    killed.kill("SIGKILL");
    await once(killed, "close");
    expect(await statesIn(at.appHome)).toEqual(["running"]);
    // Its worker counts as lost after a few seconds.
    await expect
      .poll(
        async () => {
          const stop = new AbortController();
          const before = waiting.length;
          const next = cli(["models", "check"], { ...at, interrupted: stop.signal });
          await expect.poll(() => waiting.length).toBe(before + 1);
          const states = await statesIn(at.appHome);
          stop.abort();
          await next;
          return states.sort();
        },
        { timeout: 60_000, interval: 3_000 },
      )
      .toEqual(expect.arrayContaining(["failed", "running"]));
    const states = await statesIn(at.appHome);
    expect(states.filter((state) => state === "failed")).toHaveLength(1);
    expect(states.filter((state) => state !== "failed" && state !== "cancelled")).toEqual([]);
    // Two at the same moment, each in its own window.
    const stop = new AbortController();
    const both = [];
    for (const _window of [1, 2]) {
      const before = waiting.length;
      both.push(cli(["models", "check"], { ...at, interrupted: stop.signal }));
      await expect.poll(() => waiting.length).toBe(before + 1);
    }
    const open = (await statesIn(at.appHome)).filter((state) => state === "running");
    stop.abort();
    await Promise.all(both);
    expect(open).toHaveLength(2);
  }, 120_000);

  it("leaves no run open when nobody could begin to work on it", async () => {
    const { at } = await slow();
    const system = await KernelClient.connect({ appHome: at.appHome, as: "system" });
    try {
      const model = await meet(
        chooseModel(await readModels(at.appHome), undefined),
        AbortSignal.timeout(30_000),
      );
      // Another home has no kernel, as when the kernel of this one has no place for a client more.
      const elsewhere = { appHome: folderWith({}), system, model };
      await expect(throughKernel(elsewhere, async () => "done")).rejects.toThrow();
      const { runs } = await system.call("run.list", {});
      expect(runs.map(({ state }) => state)).toEqual(["cancelled"]);
    } finally {
      system.close();
    }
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

  it("proposes no budget for a server on this computer that has a price written down, and says where the price is", async () => {
    const price = {
      input_per_mtok: 1,
      cached_input_per_mtok: 1,
      output_per_mtok: 1,
      as_of: "2026-01-01",
    };
    const { server, at } = await around({}, { models: [{ id: MODEL_ID, price }] });
    const said = await cli(["models", "check"], at);
    expect(said.exit).toBe(2);
    expect(said.err).toContain("has a price written down");
    expect(said.err).toContain("config/models.json");
    expect(said.err).not.toContain("--max-cost");
    expect(server.bodies).toEqual([]);
  });
});
