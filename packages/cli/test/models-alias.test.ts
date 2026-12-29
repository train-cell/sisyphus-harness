/** `models alias`: a second name for a model that is set up, used wherever a model is named (plan §8.1, §8.2). */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { folderWith, removeFolders } from "../../importers/test/support/folder.ts";
import { kernelBinary, removeHomes } from "../../protocol/test/client/support/real-kernel.ts";
import { KernelDoor } from "../src/kernel.ts";
import { aliasesIn, modelsIn, namedIn, readModels } from "../src/models/settings.ts";
import { changeModels } from "../src/models/write.ts";
import { chooseModel } from "../src/work/provider.ts";
import { type Around, cli } from "./support/terminal.ts";

afterEach(() => {
  removeFolders();
  removeHomes();
});

const { PATH = "" } = process.env;
const MODEL = "home/org/μοντέλο";
const provider = {
  id: "home",
  dialect: "openai",
  base_url: "http://127.0.0.1:11434/v1",
  models: [{ id: "org/μοντέλο" }],
};
const file = (more: object = {}) =>
  JSON.stringify({ default: MODEL, providers: [provider], ...more });
const providers = modelsIn(file()).providers;
/** The names live in their own file: the kernel reads config/models.json, and it refuses a key that it does not know. */
const ALIASES = join("config", "aliases.json");
const place = (text: string, aliases?: string): Around & { appHome: string } => {
  const files: Record<string, string> = { "config/models.json": text };
  if (aliases !== undefined) files[ALIASES] = aliases;
  const appHome = folderWith(files);
  return { appHome, env: { PATH, APP_HOME: appHome, HARNESS_KERNEL_BIN: kernelBinary() } };
};
const readText = (appHome: string, name: string) => readFileSync(join(appHome, name), "utf8");

describe("a second name for a model", () => {
  it("is read from its own file and gives the name of the model it stands for", () => {
    const aliases = aliasesIn(JSON.stringify({ fast: MODEL }), providers);
    expect(aliases).toEqual({ fast: MODEL });
    const settings = { ...modelsIn(file()), aliases };
    expect(namedIn(settings, "fast")).toBe(MODEL);
    // A name that is no alias stays as it is, and so does a name that is not set up at all.
    expect(namedIn(settings, MODEL)).toBe(MODEL);
    expect(namedIn(settings, "home/other")).toBe("home/other");
    // A word that the objects of JavaScript carry is no alias either.
    expect(namedIn(settings, "constructor")).toBe("constructor");
  });

  it("is used by a run: the model that it names is the one that is chosen", async () => {
    const at = place(file(), JSON.stringify({ fast: MODEL }));
    const settings = await readModels(at.appHome);
    expect(chooseModel(settings, "fast").name).toBe(MODEL);
  });

  it.each([
    ["a model that is not set up", { fast: "home/nothere" }, "not in the file"],
    [
      "another alias, which could make a circle",
      { fast: "home/org/μοντέλο", more: "fast" },
      "another alias",
    ],
    ["a name with a slash in it", { "home/fast": MODEL }, "name"],
    ["a name that is not text", { fast: 3 }, "no text"],
  ])("refuses %s", (_, aliases, said) => {
    expect(() => aliasesIn(JSON.stringify(aliases), providers)).toThrow(said);
  });

  it("is refused as a default: the default is always a model of the file", () => {
    expect(() => modelsIn(file({ default: "fast" }))).toThrow("default");
  });
});

describe("models alias", () => {
  it("writes the name into its own file, and models lists it", async () => {
    const at = place(file());
    const said = await cli(["models", "alias", "fast", MODEL], at);
    expect(said.exit, said.err).toBe(0);
    expect(JSON.parse(readText(at.appHome, ALIASES))).toEqual({ fast: MODEL });
    // The kernel reads config/models.json, and it refuses any key that it does not know: the name stays out of it.
    expect(readText(at.appHome, join("config", "models.json"))).not.toContain("aliases");
    const listed = await cli(["models"], at);
    expect(listed.out).toContain("fast");
    expect(listed.out).toContain(MODEL);
  });

  it("names a model that is not set up: nothing is written", async () => {
    const at = place(file());
    const said = await cli(["models", "alias", "fast", "home/nothere"], at);
    expect(said.exit).not.toBe(0);
    expect(() => readText(at.appHome, ALIASES)).toThrow();
    expect(readText(at.appHome, join("config", "models.json"))).not.toContain("fast");
  });

  it("chooses a model by its alias: models use keeps the model, not the name", async () => {
    const at = place(file(), JSON.stringify({ fast: MODEL }));
    const said = await cli(["models", "use", "fast"], at);
    expect(said.exit, said.err).toBe(0);
    expect(modelsIn(readText(at.appHome, join("config", "models.json"))).default).toBe(MODEL);
    expect(JSON.parse(readText(at.appHome, ALIASES))).toEqual({ fast: MODEL });
  });
});

describe("a name whose model is gone", () => {
  const GONE = "home/gone";
  const two = { default: MODEL, providers: [{ ...provider, models: [{ id: "org/μοντέλο" }] }] };
  const at = () => place(JSON.stringify(two), JSON.stringify({ fast: GONE, big: MODEL }));

  it("stops no other work: the models are listed, and the name says what is wrong with it", async () => {
    const said = await cli(["models"], { ...at(), columns: 100 });
    expect([said.exit, said.err]).toEqual([0, ""]);
    expect(said.out).toContain(`big means ${MODEL}`);
    expect(said.out).toContain('! "fast" stands for home/gone, which is not set up any more');
    expect(said.out.replace(/\s+/g, " ")).toContain("models alias fast --remove");
  });

  it("is told to programs as it is written", async () => {
    const said = await cli(["models", "--json"], at());
    expect(said.json()).toMatchObject({ aliases: { fast: GONE, big: MODEL }, gone: ["fast"] });
  });

  it("is refused where it is used, with what it stands for and the way out", async () => {
    const folder = at();
    for (const words of [
      ["run", "--model", "fast", "Τι κάνει;"],
      ["models", "use", "fast"],
      ["models", "tokens", "fast"],
    ]) {
      const said = await cli(words, { ...folder, cwd: folder.appHome });
      expect(said.exit, words.join(" ")).toBe(2);
      expect(said.err.replace(/\s+/g, " ")).toContain(
        '"fast" stands for home/gone, which is not set up any more',
      );
    }
    // The other name works as before.
    expect((await cli(["models", "use", "big"], folder)).exit).toBe(0);
  });

  it("stays when its model goes, so that it works again when the model is back", async () => {
    const folder = place(file(), JSON.stringify({ fast: MODEL }));
    const other = { ...provider, models: [{ id: "small" }] };
    const door = new KernelDoor(folder.env as Record<string, string>);
    try {
      const without = await changeModels(door, (before) => ({
        ...{ default: "home/small", routing: before.routing, ask_ports: before.ask_ports },
        providers: modelsIn(JSON.stringify({ providers: [other] })).providers,
      }));
      expect(without.aliases).toEqual({ fast: MODEL });
      expect(() => namedIn(without, "fast")).toThrow("not set up any more");
      // An old name waits for its model, and no new one is given to a model that is not there.
      const aliases = { ...without.aliases, other: MODEL };
      await expect(changeModels(door, (before) => ({ ...before, aliases }))).rejects.toThrow(
        "not in the file",
      );
      const back = await changeModels(door, (before) => ({
        ...{ ...before, default: MODEL, providers },
      }));
      expect(namedIn(back, "fast")).toBe(MODEL);
    } finally {
      await door.close();
    }
  });
});

describe("a file of names that is broken", () => {
  const BROKEN = '{ "fast": ';

  it("stops nobody who uses no name, and is not written over", async () => {
    const at = place(file(), BROKEN);
    const listed = await cli(["models"], at);
    expect(listed.exit, listed.err).toBe(0);
    expect(listed.out).toContain(MODEL);
    expect(listed.out).toContain("! config/aliases.json: it is no JSON");
    expect((await cli(["models", "use", MODEL], at)).exit).toBe(0);
    expect(readText(at.appHome, ALIASES)).toBe(BROKEN);
    const named = await cli(["models", "use", "fast"], at);
    expect([named.exit, named.err]).toEqual([2, expect.stringContaining("config/aliases.json")]);
    for (const more of [
      ["more", MODEL],
      ["fast", "--remove"],
    ]) {
      const said = await cli(["models", "alias", ...more], at);
      expect([said.exit, said.err]).toEqual([2, expect.stringContaining("config/aliases.json")]);
    }
    expect(readText(at.appHome, ALIASES)).toBe(BROKEN);
  });
});

describe("models alias --remove", () => {
  it("takes a name away, also the last one and one whose model is gone", async () => {
    const at = place(file(), JSON.stringify({ fast: "home/gone", big: MODEL }));
    const first = await cli(["models", "alias", "fast", "--remove"], at);
    expect(first.exit, first.err).toBe(0);
    expect(first.out).toContain("fast is no name of a model any more");
    expect(JSON.parse(readText(at.appHome, ALIASES))).toEqual({ big: MODEL });
    const last = await cli(["models", "alias", "big", "--remove", "--json"], at);
    expect(last.json()).toEqual({ alias: "big", model: null, aliases: {} });
    expect(JSON.parse(readText(at.appHome, ALIASES))).toEqual({});
    expect((await readModels(at.appHome)).aliases).toBeUndefined();
  });

  it.each([
    [["fast"], "PROVIDER/MODEL, or --remove"],
    [["fast", MODEL, "--remove"], "PROVIDER/MODEL, or --remove"],
    [["other", "--remove"], '"other" is no name of a model'],
  ])("refuses %j", async (words, why) => {
    const at = place(file(), JSON.stringify({ fast: MODEL }));
    const said = await cli(["models", "alias", ...words], at);
    expect([said.exit, said.err]).toEqual([2, expect.stringContaining(why)]);
    expect(JSON.parse(readText(at.appHome, ALIASES))).toEqual({ fast: MODEL });
  });
});
