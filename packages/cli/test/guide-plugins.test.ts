/** What `docs/guides/PLUGINS.md` says about the room for an input is what the check of a plugin gives it. */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { commandText, MAX_COMMAND_BYTES, MAX_OUTPUT_BYTES } from "@harness/protocol";
import { expect, it } from "vitest";
import { loadSource } from "../../organ-sdk/src/index.ts";
import { commandWords } from "../../organ-sdk/src/run.ts";

const KIB = 1024;
const ROOT = new URL("../../../", import.meta.url);
const GUIDE = readFileSync(new URL("docs/guides/PLUGINS.md", ROOT), "utf8").replaceAll(
  /\s+/gu,
  " ",
);

/** The command with which the check starts the program of the template, with this text as its input. */
function command(input: string): string {
  const plugin = loadSource(fileURLToPath(new URL("templates/organs/toolpack_template", ROOT)));
  const files = plugin.files.map(({ path, sha256 }) => ({ path, sha256 }));
  return commandText(commandWords(plugin), JSON.stringify({ files, input, project: null }));
}

it("the input goes into the command together with the list of the files, and about 60 KiB stay for it", () => {
  const rest = MAX_COMMAND_BYTES - Buffer.byteLength(command(""));

  expect(rest).toBeGreaterThan(60 * KIB);
  expect(rest).toBeLessThan(63 * KIB);
  expect(() => command("a".repeat(rest))).not.toThrow();
  expect(() => command("a".repeat(rest + 1))).toThrow(/longer than what a program can read/u);
  expect(GUIDE).toContain(`may have ${MAX_COMMAND_BYTES / KIB} KiB together`);
  expect(GUIDE).toContain("about 60 KiB for the input");
});

it("an apostrophe takes four bytes of that room", () => {
  const more = Buffer.byteLength(command("'")) - Buffer.byteLength(command(""));

  expect(more).toBe(4);
  expect(GUIDE).toContain("an apostrophe (`'`) counts as four bytes");
});

it("the guide names the longest answer of a program in the check", () => {
  expect(GUIDE).toContain(`An answer may have ${MAX_OUTPUT_BYTES / KIB} KiB`);
});
