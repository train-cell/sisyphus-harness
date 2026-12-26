/**
 * What counts as the program of an arm of this harness (plan §11.3): a run of the Arena goes on only with the same one. And what its kernel is
 * told of this computer. Nothing is started.
 */
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir, userInfo } from "node:os";
import { join, relative, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { digestOfProgram, filesOfProgram } from "../../../../evals/arena/program.ts";
import { envOfKernel } from "../../../../evals/arena/settings.ts";

const ROOT = resolve(import.meta.dirname, "../../../..");
const folders: string[] = [];
afterEach(() => {
  for (const folder of folders.splice(0)) rmSync(folder, { recursive: true });
});
function newFolder(): string {
  const folder = mkdtempSync(join(tmpdir(), "program-"));
  folders.push(folder);
  return folder;
}

/** The folders of the packages of this checkout that a package loads, and those that they load. */
function loadedBy(folder: string, found = new Set<string>()): Set<string> {
  const { dependencies = {} } = JSON.parse(readFileSync(join(folder, "package.json"), "utf8")) as {
    dependencies?: Record<string, string>;
  };
  for (const [name, version] of Object.entries(dependencies)) {
    if (!version.startsWith("workspace:")) continue;
    const place = realpathSync(join(folder, "node_modules", name));
    if (found.has(place)) continue;
    found.add(place);
    loadedBy(place, found);
  }
  return found;
}

describe("the program of an arm", () => {
  it("has every package of this checkout that the command line loads, and the texts that it gives to a model", async () => {
    const files = await filesOfProgram(process.env);
    const loaded = [...loadedBy(join(ROOT, "packages/cli"))].map((place) => relative(ROOT, place));
    expect(loaded).toContain("vendor/pi-agent");
    const isIn = (name: string) => files.some((file) => file.startsWith(`${name}/src/`));
    expect(loaded.filter((name) => !isIn(name))).toEqual([]);
    for (const text of ["defaults/skills/greek-text/SKILL.md", "defaults/rules/keep-the-check.md"])
      expect(files).toContain(text);
    expect(files.filter((file) => /\/test\/|README/u.test(file))).toEqual([]);
  });

  it("is another one with another kernel, and with another program that the kernel starts", async () => {
    const folder = newFolder();
    const kernel = join(folder, "harness-kernel");
    writeFileSync(kernel, "one");
    const { PATH = "" } = process.env;
    const digest = () => digestOfProgram({ PATH, HARNESS_KERNEL_BIN: kernel });
    const seen = [await digest(), await digest()];
    expect(seen[1]).toBe(seen[0]);
    for (const name of ["harness-kernel", "harness-code", "harness-sandbox-bridge"]) {
      writeFileSync(join(folder, name), "two");
      seen.push(await digest());
    }
    expect(new Set(seen).size).toBe(4);
  });
});

describe("the kernel of an arm", () => {
  it("knows the home of the person only for a model with a key, and nobody else is told", async () => {
    const env = { PATH: "/usr/bin", HOME: "/the/empty/folder/of/an/attempt" };
    for (const secret of [null, "cloud-key"]) {
      const home = newFolder();
      mkdirSync(join(home, "config"), { mode: 0o700 });
      const provider = { id: "cloud", dialect: "openai", base_url: "https://models.example/v1" };
      const providers = [{ ...provider, secret, models: [{ id: "m" }] }];
      const file = JSON.stringify({ default: "cloud/m", providers });
      writeFileSync(join(home, "config/models.json"), file, { mode: 0o600 });
      const told = await envOfKernel(home, env);
      expect(told).toEqual(secret === null ? env : { ...env, HOME: userInfo().homedir });
    }
    expect(env.HOME).toBe("/the/empty/folder/of/an/attempt");
  });
});
