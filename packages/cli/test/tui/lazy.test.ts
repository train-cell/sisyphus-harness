/**
 * A command that is not the interface does not load it, and neither what serves an editor nor the browser: the start of every command would
 * become slower by them (plan §7.8).
 */
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const HERE = import.meta.dirname;
const PROGRAM = resolve(HERE, "../../src/bin.ts");
let home = "";
beforeAll(() => {
  home = mkdtempSync(join(tmpdir(), "lazy-"));
});
afterAll(() => rmSync(home, { recursive: true, force: true }));

function loadedBy(words: readonly string[]): { readonly files: string[]; readonly said: string } {
  const loader = join(HERE, "support/loaded.ts");
  const { stderr, stdout } = spawnSync(process.execPath, ["--import", loader, PROGRAM, ...words], {
    encoding: "utf8",
    env: { PATH: process.env.PATH ?? "", HOME: home, APP_HOME: join(home, "app") },
    cwd: home,
  });
  const [, list = "[]"] = /^LOADED (.*)$/m.exec(stderr) ?? [];
  return { files: JSON.parse(list) as string[], said: stdout + stderr };
}
const ofInterface = (files: readonly string[]) =>
  files.filter((file) =>
    /pi-tui|agentclientprotocol|playwright-core|\/src\/(?:art|acp)\/|\/src\/tui\/(?!command\.ts)/.test(
      file,
    ),
  );

describe("a command that is not the interface", () => {
  it.each([
    [["--version"]],
    [["--help"]],
    [["models"]],
    [["sessions"]],
    [["tui", "--help"]],
    [["acp", "--help"]],
  ])("%j loads nothing of it", (words) => {
    const { files } = loadedBy(words);
    expect(files.some((file) => file.endsWith("/packages/cli/src/main.ts"))).toBe(true);
    expect(ofInterface(files)).toEqual([]);
  });

  it("without a terminal the program lists its commands, and the interface says what it needs", () => {
    const bare = loadedBy([]);
    expect(bare.said).toContain("Exit codes");
    expect(ofInterface(bare.files)).toEqual([]);
    const asked = loadedBy(["tui"]);
    expect(asked.said).toContain("the interface needs a terminal");
    expect(ofInterface(asked.files)).toEqual([]);
    const json = loadedBy(["tui", "--json"]);
    expect(json.said).toContain('"code":"ERR_USAGE"');
  });
});
