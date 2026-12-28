/**
 * The folder of the plugin (plan §13, M6.4 brief): one folder below the home of the program, mode 0700, with a temporary part, and no
 * other path opened by the plugin's sources. The test homes are made under the worktree's cache, and removed after each test.
 */
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { ensurePluginFolder, inside, pluginFolder } from "../../src/whatsapp/paths.ts";

const homes: string[] = [];

function freshHome(): string {
  const base = resolve(process.cwd(), ".cache", "paths-test");
  mkdirSync(base, { recursive: true });
  const home = mkdtempSync(join(base, "home-"));
  homes.push(home);
  return home;
}

const modeOf = (path: string): number => statSync(path).mode & 0o777;

afterEach(() => {
  for (const home of homes.splice(0)) rmSync(home, { recursive: true, force: true });
});

describe("paths", () => {
  it("the plugin makes one folder below the home, with a temporary part, each with mode 0700 and nothing else", () => {
    const home = freshHome();
    ensurePluginFolder(home);
    expect(readdirSync(home)).toEqual(["gateways"]);
    expect(readdirSync(join(home, "gateways"))).toEqual(["whatsapp"]);
    expect(readdirSync(pluginFolder(home))).toEqual(["tmp"]);
    expect(modeOf(pluginFolder(home))).toBe(0o700);
    expect(modeOf(join(pluginFolder(home), "tmp"))).toBe(0o700);
  });

  it("a name that leaves the folder, or is absolute, is refused with its code", () => {
    const home = freshHome();
    ensurePluginFolder(home);
    for (const name of ["/etc/passwd", "../secrets.json", "a/../../x", "..", "."]) {
      expect(() => inside(home, name), name).toThrow(/ERR_PLUGIN_PATH/);
    }
  });

  it("a name inside the folder is accepted, and a name that only starts with two dots is inside too", () => {
    const home = freshHome();
    expect(inside(home, "cards.json")).toBe(join(pluginFolder(home), "cards.json"));
    expect(inside(home, "tmp/voice-1.ogg")).toBe(join(pluginFolder(home), "tmp", "voice-1.ogg"));
    expect(inside(home, "..cards")).toBe(join(pluginFolder(home), "..cards"));
  });

  it("the sources of the plugin open no path of their own: no home folder of the user, no session folder", () => {
    const sources = fileURLToPath(new URL("../../src/whatsapp/", import.meta.url));
    for (const file of readdirSync(sources).filter((name) => name.endsWith(".ts"))) {
      const text = readFileSync(join(sources, file), "utf8");
      expect(text, file).not.toMatch(/homedir\(|process\.env\.HOME|\/Users\//);
    }
  });
});
