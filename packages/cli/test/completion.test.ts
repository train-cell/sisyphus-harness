/** `completion zsh|bash|fish`: a script made from the table of commands, which we do not write into anybody's shell files (M1.9 f-terminal §8). */
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BRAND } from "@harness/protocol";
import { afterAll, describe, expect, it } from "vitest";
import type { Command } from "../src/command.ts";
import { completionOf } from "../src/commands/completion.ts";
import { COMMANDS } from "../src/commands.ts";
import { cli } from "./support/terminal.ts";

const topWords = () => [
  ...new Set(COMMANDS.filter((c) => !c.isHidden).map(({ name }) => name.split(" ")[0])),
];

const work = mkdtempSync(join(tmpdir(), "completion-"));
afterAll(() => rmSync(work, { recursive: true, force: true }));

describe("the script of each shell", () => {
  it.each(["zsh", "bash", "fish"] as const)(
    "%s names every command of the table and the options of run",
    (shell) => {
      const script = completionOf(shell, COMMANDS);
      for (const word of topWords()) expect(script).toContain(word);
      // zsh and bash write an option with its dashes, fish writes it as `-l name`.
      expect(script).toMatch(shell === "fish" ? /-l mode\b/ : /--mode\b/);
      expect(script).toContain("devices");
      expect(script).toContain("allow");
    },
  );

  it.each(["zsh", "bash", "fish"] as const)(
    "%s is made from the table: a command that the table has gets in",
    (shell) => {
      // stands in: a command of its own, so that the script is made from the table and not from a list of ours
      const made: Command = {
        name: "zzfake",
        places: [],
        options: { "zz-flag": { type: "boolean" } },
        summary: "a command of a test",
        help: "",
        run: async () => 0,
      };
      const script = completionOf(shell, [...COMMANDS, made]);
      expect(script).toContain("zzfake");
      expect(script).toContain("zz-flag");
      expect(completionOf(shell, COMMANDS)).not.toContain("zzfake");
    },
  );

  it.each(["zsh", "bash", "fish"] as const)(
    "%s leaves out the hidden commands, which are not for a person to type",
    (shell) => {
      const hidden = COMMANDS.filter((c) => c.isHidden === true).map((c) => c.name.split(" ")[0]);
      expect(hidden.length).toBeGreaterThan(0);
      const script = completionOf(shell, COMMANDS);
      for (const name of hidden)
        if (!topWords().includes(name)) expect(script).not.toMatch(new RegExp(`\\b${name}\\b`));
    },
  );

  it("is a script that the shell reads without an error", () => {
    const bash = join(work, `${BRAND.command}.bash`);
    writeFileSync(bash, completionOf("bash", COMMANDS));
    expect(execFileSync("bash", ["-n", bash]).toString()).toBe("");
    const zsh = join(work, `_${BRAND.command}`);
    writeFileSync(zsh, completionOf("zsh", COMMANDS));
    expect(execFileSync("zsh", ["-n", zsh]).toString()).toBe("");
  });

  it("puts the summary of each command next to its name in zsh and fish, with quotes that hold", () => {
    // stands in: a command of its own, so that the script is made from the table and not from a list of ours
    const made: Command = {
      name: "zzquote",
      places: [],
      options: {},
      summary: 'it\'s a "quoted" one: with a colon',
      help: "",
      run: async () => 0,
    };
    const zsh = completionOf("zsh", [made]);
    expect(zsh).toContain("zzquote");
    expect(zsh).toContain("it'\\''s");
    const fish = completionOf("fish", [made]);
    expect(fish).toContain("zzquote");
  });
});

describe("completion", () => {
  it("prints the script of the shell that is named, and nothing else", async () => {
    const said = await cli(["completion", "bash"]);
    expect(said.exit).toBe(0);
    expect(said.out).toContain("complete -F");
    expect(said.out).toBe(completionOf("bash", COMMANDS));
  });

  it("says the shells it knows when the shell is not one of them, and points to --help when it is missing", async () => {
    const missing = await cli(["completion"]);
    expect(missing.exit).toBe(2);
    expect(missing.err).toContain("completion needs SHELL");
    const typo = await cli(["completion", "tcsh"]);
    expect(typo.exit).toBe(2);
    expect(typo.err).toContain('completion takes zsh, bash or fish, not "tcsh"');
  });

  it("refuses --json: it prints a script for a shell, not a value", async () => {
    const said = await cli(["completion", "zsh", "--json"]);
    expect(said.exit).toBe(2);
  });
});
