/** The script that shows a whole task, as a person starts it. */
import { execFile } from "node:child_process";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { expect, it } from "vitest";

const SCRIPT = fileURLToPath(new URL("./show-run.ts", import.meta.url));

it("shows every event as the kernel has it, the receipt, and what became of the file", async () => {
  const { stdout } = await promisify(execFile)(process.execPath, [SCRIPT]);
  const lines = stdout.split("\n");
  const numbers = lines.flatMap((line) => /^ *(\d+) [a-z_]+ \{/.exec(line)?.[1] ?? []).map(Number);
  expect(numbers.length).toBeGreaterThan(20);
  expect(numbers).toEqual(numbers.map((_, index) => index + 1));
  for (const word of ["token_delta", "tool_start", "tool_result", '"phase":"retry"']) {
    expect(stdout).toContain(word);
  }
  expect(stdout).toContain('"terminal_state": "succeeded"');
  expect(stdout).toContain("note.md: διορθωμένο");
});
