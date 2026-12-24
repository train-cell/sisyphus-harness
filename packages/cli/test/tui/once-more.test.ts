import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { describe, expect, it } from "vitest";
import { onceMore } from "../../src/tui/once-more.ts";

const run = promisify(execFile);
const ended = (signal: string) => () => run("sh", ["-c", `kill -${signal} $$; sleep 5`]);

/** Ctrl-C in a terminal reaches every program that was started there, also a git that only reads. */
describe("a look that Ctrl-C has cut off", () => {
  it("is taken once more", async () => {
    const looks = [ended("INT"), async () => "seen"];
    expect(await onceMore(async () => looks.shift()?.())).toBe("seen");
  });

  it("is not taken again and again, and every other failure is said at once", async () => {
    let times = 0;
    const look = (act: () => Promise<unknown>) => () => {
      times += 1;
      return act();
    };
    await expect(onceMore(look(ended("INT")))).rejects.toMatchObject({ signal: "SIGINT" });
    expect(times).toBe(2);
    await expect(onceMore(look(() => run("sh", ["-c", "exit 3"])))).rejects.toMatchObject({
      code: 3,
    });
    await expect(onceMore(look(ended("TERM")))).rejects.toMatchObject({ signal: "SIGTERM" });
    expect(times).toBe(4);
  });
});
