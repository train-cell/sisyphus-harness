/** `models alias`: a second name for a model that is set up, used wherever a model is named (plan §8.1, §8.2). */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { folderWith, removeFolders } from "../../importers/test/support/folder.ts";
import { kernelBinary, removeHomes } from "../../protocol/test/client/support/real-kernel.ts";
import { aliasesIn, modelsIn, namedIn, readModels } from "../src/models/settings.ts";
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
