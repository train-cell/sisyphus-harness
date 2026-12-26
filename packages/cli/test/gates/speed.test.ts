/**
 * The budgets of plan §7.8 are measured, and a miss is said (plan §18 M1). How fast a computer is depends on what else it does, so no
 * number fails a test. That each budget is measured, and what the report says about it, does.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { kernelBinary } from "../../../protocol/test/client/support/real-kernel.ts";
import { measure } from "../speed/measure.ts";

const DOCS = join(import.meta.dirname, "../../../../docs");
/** Each budget of the plan, and the parts of the report that stand for it. */
const BUDGETS: Record<string, readonly string[]> = {
  "Terminal ready for input, cold start": ["Terminal ready for input, a new program"],
  "Permission check in the kernel, p95": ["Permission check in the kernel"],
  "Harness overhead per turn, p95": ["Overhead of a turn"],
  "Local action acknowledged in the UI, p95": [
    "Enter: the task is taken",
    "Esc: the task is asked to stop",
    "An action on the page is acknowledged",
  ],
  "Python processes in a plain coding session": ["Python programs in a plain session"],
};
const cellsOf = (line: string) =>
  line
    .split("|")
    .slice(1, -1)
    .map((cell) => cell.trim());
/** "At most 500 ms", "500 ms", "none": the number of milliseconds, or 0. */
const limitOf = (text: string) => Number(/(\d+) ms/.exec(text)?.[1] ?? 0);

const planned = new Map(
  (/### 7\.8 [\s\S]*?\n---/.exec(readFileSync(join(DOCS, "PLAN.md"), "utf8"))?.[0] ?? "")
    .split("\n")
    .filter((line) => line.startsWith("| ") && !line.startsWith("| Part"))
    .map((line) => cellsOf(line))
    .map(([part = "", target = ""]) => [part, limitOf(target)] as const),
);
const reported = readFileSync(join(DOCS, "SPEED.md"), "utf8")
  .split("\n")
  .filter((line) => line.startsWith("| "))
  .map(cellsOf);

describe("the budgets of the plan", () => {
  it("are the ones that this test knows", () => {
    expect([...planned.keys()]).toEqual(Object.keys(BUDGETS));
  });

  it("are measured by one command, whatever computer it is", async () => {
    const lines = await measure(kernelBinary(), { starts: 2, turns: 21, checks: 12 });
    const limits = [500, 500, 5, 50, 0];
    expect(lines.map(({ name }) => name)).toEqual([
      "Start of a command that asks nobody",
      "Start of a command that asks the kernel",
      "Permission check in the kernel",
      "Overhead of a turn",
      "Python programs in a plain session",
    ]);
    for (const [at, { target, p50, p95, held, unit }] of lines.entries()) {
      expect(limitOf(target)).toBe(limits[at]);
      expect(p95).toBeGreaterThanOrEqual(p50);
      expect(held).toBe(p95 <= (limits[at] ?? 0));
      if (unit === "ms") expect(p50).toBeGreaterThan(0);
    }
  }, 180_000);

  it.each(Object.entries(BUDGETS))("%s: stands in the report with its numbers", (name, parts) => {
    for (const part of parts) {
      const rows = reported.filter(([first]) => first === part);
      expect(rows.length, part).toBeGreaterThan(0);
      for (const [, budget = "", ...numbers] of rows) {
        expect(limitOf(budget)).toBe(planned.get(name));
        expect(numbers.slice(0, -1).join(" ")).toMatch(/\d ms|none/);
      }
    }
  });

  it("are called missed where a number is above them, and only there", () => {
    const measured = reported.filter(([, budget = ""]) => /^\d+ ms$/.test(budget));
    expect(measured.length).toBeGreaterThan(5);
    for (const row of measured) {
      const [part, budget = "", ...rest] = row;
      const worst = rest.slice(0, -1).map((cell) => Number(/([\d.]+) ms$/.exec(cell)?.[1]));
      expect(worst.every(Number.isFinite), part).toBe(true);
      const isOver = worst.some((p95) => p95 > limitOf(budget));
      expect(/missed/.test(rest.at(-1) ?? ""), row.join(" | ")).toBe(isOver);
    }
  });
});
