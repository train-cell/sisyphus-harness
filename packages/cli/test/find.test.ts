/** Only the file of the command that was asked for is loaded (plan §7.8), and it is the same command as in the list. */
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { COMMANDS } from "../src/commands.ts";
import { find, NAMES } from "../src/find.ts";

describe("the file of a command", () => {
  it("is known for each command of the list, and for no other", () => {
    expect([...NAMES].sort()).toEqual(COMMANDS.map(({ name }) => name).sort());
  });

  it("has the very command of the list, with the words that follow", async () => {
    for (const command of COMMANDS) {
      const found = await find([...command.name.split(" "), "--json"]);
      expect(found?.command, command.name).toBe(command);
      expect(found?.rest, command.name).toEqual(["--json"]);
    }
    expect(await find(["dance"])).toBeNull();
    expect(await find([])).toBeNull();
  });
});

describe("a start of the program", () => {
  const loaded = (...words: string[]): string[] => {
    const seen = `
      import { registerHooks } from "node:module";
      registerHooks({ load: (url, context, next) => (process.stderr.write("loads " + url + "\\n"), next(url, context)) });
    `;
    const { stderr, status } = spawnSync(
      process.execPath,
      [
        "--import",
        `data:text/javascript,${encodeURIComponent(seen)}`,
        fileURLToPath(new URL("../src/bin.ts", import.meta.url)),
        ...words,
      ],
      { encoding: "utf8", env: { PATH: process.env.PATH ?? "", APP_HOME: process.env.APP_HOME } },
    );
    expect(status).toBe(0);
    return stderr.split("\n").flatMap((line) => /^loads (.+)$/.exec(line)?.[1] ?? []);
  };

  it("loads the command that was asked for and none of the others", () => {
    const files = loaded("cancel", "--help");
    expect(files.filter((file) => file.includes("/cli/src/commands/"))).toEqual([
      expect.stringContaining("/cli/src/commands/cancel.ts"),
    ]);
    expect(files.length).toBeLessThan(300);
  });

  it("loads the client of a provider only when a model is asked", () => {
    const files = loaded("run", "--help");
    expect(files.some((file) => file.endsWith("/cli/src/commands/run.ts"))).toBe(true);
    const clients = /node_modules\/(?:openai|@anthropic-ai\/sdk)\//;
    expect(files.filter((file) => clients.test(file))).toEqual([]);
  });
});
