/** The command text that a program gets in the sandbox, with its input, and the Node that a script runs on. */
import { spawnSync } from "node:child_process";
import { describe, expect, it } from "vitest";
import { commandLine, commandText, MAX_COMMAND_BYTES, systemNode } from "../../src/index.ts";

const ODD = [`it's; rm -rf / 'Καλημέρα'`, `''`, "", '$HOME `id` "x" \\', "a\nb\t*", "-n", "%s"];

describe("the command text", () => {
  it("leaves nothing outside of its quoted words that a shell could read as an order", () => {
    const text = commandText(["/usr/bin/true", ...ODD], ODD.join("|"));
    const bare = text.replaceAll(/'[^']*'(?:\\''[^']*')*/g, "Q");
    expect(bare).toBe("printf %s Q | Q Q Q Q Q Q Q Q");
    expect(commandLine([""])).toBe("''");
  });

  it("gives a shell exactly the words and the input that were meant", () => {
    const script =
      "process.stdin.pipe(process.stdout); console.log(JSON.stringify(process.argv.slice(1)));";
    for (const input of ["", `{"prompt":"it's 'Καλημέρα' 🦉"}`, "%s %d \\n\n"]) {
      const text = commandText([process.execPath, "-e", script, "--", ...ODD], input);
      const { stdout, status } = spawnSync("/bin/sh", ["-c", text], { encoding: "utf8", env: {} });
      expect({ stdout, status }).toEqual({ stdout: `${JSON.stringify(ODD)}\n${input}`, status: 0 });
    }
  });

  it("is refused when the kernel would not read all of it, with the bytes that are too many", () => {
    const words = ["/usr/bin/true"];
    const room = MAX_COMMAND_BYTES - commandText(words, "").length;
    expect(Buffer.byteLength(commandText(words, "a".repeat(room)))).toBe(MAX_COMMAND_BYTES);
    const refused = { name: "ProgramError", code: "ERR_PROGRAM_INPUT" };
    expect(() => commandText(words, "a".repeat(room + 1))).toThrow(
      expect.objectContaining({ ...refused, over: 1, message: expect.stringContaining("1 bytes") }),
    );
    expect(() => commandText(words, "ω".repeat(room))).toThrow(
      expect.objectContaining({ ...refused, over: room }),
    );
  });
});

it("a script runs on the Node that runs us, by a name in a folder of the system", () => {
  expect(systemNode()).toMatch(/^\/(?:usr|opt)\//);
  expect(() => systemNode("/Users/example/.nvm/node")).toThrow(
    expect.objectContaining({ code: "ERR_PROGRAM_PLACE", over: 0 }),
  );
});
