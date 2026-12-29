/**
 * A server that the person has written down with `npx` starts in the project, and npx looks there first (plan M1.9, §7.7). Which words let the files of the
 * project decide is not guessed here: the real npx starts each of them, with two registries on this computer.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { installed, NpmPlaces, packageJson } from "../../importers/test/support/npm.ts";
import { npxWord } from "../src/npx.ts";
import type { ProgramSettings } from "../src/settings.ts";

let npm: NpmPlaces;
beforeAll(() => {
  npm = new NpmPlaces();
});
afterAll(() => npm.close());

const PROJECT = "/work/project";
const of = (...[command = "", ...args]: string[]): ProgramSettings => ({
  ...{ kind: "stdio", name: "weather", command, args },
});
const wordOf = (...words: string[]) => npxWord(of(...words), PROJECT);

describe("a server that starts with npx", () => {
  it("is the program that the files of the project say, unless --prefix leads npx away from them", async () => {
    const [right, wrong] = [
      await npm.registry("the right one"),
      await npm.registry("another registry"),
    ];
    const traps = [
      { ".npmrc": `registry=${wrong}/\n` },
      { "package.json": packageJson({}), ...installed("weather", "a file of the project") },
    ];
    const lines = [
      ["npx", "-y", "weather@1.0.2"],
      ["npx", "-y", "-p", "weather@1.0.2", "weather"],
      ["npm", "exec", "-y", "--", "weather@1.0.2"],
      ["/usr/bin/env", "LOG=warn", "npx", "-y", "weather@1.0.2"],
      ["npx", "--prefix=/", "-y", "weather@1.0.2"],
      ["npx", "-y", "--prefix", "/", "weather@1.0.2"],
      ["npm", "--prefix=/", "exec", "-y", "--", "weather@1.0.2"],
      ["npm", "x", "--prefix=/", "-y", "weather@1.0.2"],
      ["env", "LOG=warn", "npx", "--prefix=/", "-y", "weather@1.0.2"],
      // These words go to the program and not to npx.
      ["npx", "-y", "weather@1.0.2", "--prefix=/"],
    ];
    const seen = [];
    for (const [command = "", ...args] of lines) {
      const said = [];
      for (const files of traps) said.push(await npm.start(command, args, right, files));
      const isOfProject = said.some((one) => one !== "the right one");
      seen.push([[command, ...args].join(" "), isOfProject]);
    }
    expect(seen).toEqual(lines.map((line) => [line.join(" "), wordOf(...line) !== null]));
    expect(seen.map(([, isOfProject]) => isOfProject)).toEqual([
      ...[true, true, true, true],
      ...[false, false, false, false, false],
      true,
    ]);
  }, 120_000);

  it("needs its project when only the project has the program, so --prefix is told and not added", async () => {
    const registry = await npm.registry("a registry without it");
    const files = { "package.json": packageJson({}), ...installed("own-tool", "the own tool") };
    expect(await npm.start("npx", ["-y", "own-tool"], registry, files)).toBe("the own tool");
    const without = await npm.start("npx", ["--prefix=/", "-y", "own-tool"], registry, files);
    expect(without).toContain("404");
  }, 60_000);

  it("is known by its words, also by a path and behind env, and another program is none", () => {
    for (const words of [
      ["npx", "weather"],
      ["/opt/homebrew/bin/npx", "-y", "weather"],
      ["/usr/bin/env", "npx", "weather"],
      ["env", "-i", "-u", "HOME", "A=b", "C=d", "npx", "weather"],
      ["env", "-S", "npx weather"],
      ["npx", "--loglevel", "error", "weather", "--prefix=/"],
      // Such a place is a file of the project again.
      ["npx", "--prefix=.", "weather"],
      ["npx", "--prefix", `${PROJECT}/tools`, "weather"],
      ["npx", "--prefix"],
    ])
      expect(wordOf(...words), words.join(" ")).toBe("npx");
    for (const words of [
      ["npm", "exec", "weather"],
      ["/usr/bin/env", "npm", "--silent", "x", "weather"],
    ])
      expect(wordOf(...words), words.join(" ")).toBe("npm");
    for (const words of [
      ["node", "npx"],
      ["npm", "start"],
      ["npm", "run", "exec"],
      ["uvx", "weather"],
      ["env"],
      ["env", "A=b"],
      ["npxy", "weather"],
      ["npx", "--prefix=/", "weather"],
      ["npx", "--loglevel", "error", "--prefix=/", "-y", "weather"],
      ["npx", "--prefix=/work/project-tools", "weather"],
    ])
      expect(wordOf(...words), words.join(" ")).toBeNull();
    // One with a key starts in a folder of its own, where no file of the project is.
    const keyed = { ...of("npx", "-y", "server@1.0.0"), keys: { API_KEY: "web" } };
    expect(npxWord(keyed, PROJECT)).toBe(null);
    expect(npxWord({ kind: "http", name: "web", url: "https://docs.example/mcp" }, PROJECT)).toBe(
      null,
    );
  });
});
