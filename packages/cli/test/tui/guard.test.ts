/** Whatever ends the interface, it hears of it first and gives everything back (plan H13). */
import { EventEmitter } from "node:events";
import { describe, expect, it } from "vitest";
import { type Ending, guard } from "../../src/tui/guard.ts";

function around(isRaw = true) {
  const [program, stdin, stdout, stderr] = Array.from({ length: 4 }, () => new EventEmitter());
  const old: string[] = [];
  const listen = (on: EventEmitter | undefined, name: string) => on?.on(name, () => old.push(name));
  listen(program, "SIGINT");
  listen(program, "SIGTERM");
  listen(stdout, "error");
  listen(stderr, "error");
  const heard: string[] = [];
  const release = guard({ program, stdin, stdout, stderr } as Parameters<typeof guard>[0], {
    onInterrupt: () => heard.push("interrupt"),
    onEnd: (ending: Ending) => heard.push(ending.why),
    isRaw,
    onWarning: (warning: Error) => heard.push(`warning ${warning.message}`),
  });
  return { program, stdin, stdout, stderr, old, heard, release } as {
    [name in "program" | "stdin" | "stdout" | "stderr"]: EventEmitter;
  } & { old: string[]; heard: string[]; release: () => void };
}

describe("the guard of the terminal", () => {
  it("hears each end, and nobody from before does as long as it is there", () => {
    const { program, heard, old } = around();
    for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) program.emit(signal);
    program.emit("uncaughtException", new Error("x"));
    program.emit("unhandledRejection", new Error("y"));
    program.emit("warning", new Error("w"));
    expect(heard).toEqual(["interrupt", "asked", "gone", "broken", "broken", "warning w"]);
    expect(old).toEqual([]);
  });

  it("says that the terminal has gone when nobody can write to it or read from it", () => {
    for (const [name, code] of [
      ["stdout", "EIO"],
      ["stderr", "EIO"],
      ["stdin", "EIO"],
      ["stdout", "EPIPE"],
    ] as const) {
      const at = around();
      at[name].emit("error", Object.assign(new Error("closed"), { code }));
      expect([at.heard, at.old]).toEqual([["gone"], []]);
    }
  });

  it("knows by the end of the input that a terminal has gone, unless a person can end it with a key", () => {
    const raw = around();
    raw.stdin.emit("end");
    const lines = around(false);
    lines.stdin.emit("end");
    expect([raw.heard, lines.heard]).toEqual([["gone"], []]);
  });

  it("gives all of it back", () => {
    const at = around();
    at.release();
    at.program.emit("SIGINT");
    at.program.emit("SIGTERM");
    at.stdout.emit("error", new Error("z"));
    expect([at.heard, at.old]).toEqual([[], ["SIGINT", "SIGTERM", "error"]]);
    expect(at.program.listenerCount("SIGHUP") + at.program.listenerCount("uncaughtException")).toBe(
      0,
    );
  });

  it("goes on to swallow the errors of a terminal that has gone: a word for nobody is no error", () => {
    const at = around();
    at.program.emit("SIGHUP");
    at.release();
    at.stdout.emit("error", Object.assign(new Error("closed"), { code: "EIO" }));
    at.stderr.emit("error", Object.assign(new Error("closed"), { code: "EIO" }));
    expect([at.heard, at.old]).toEqual([["gone"], []]);
  });
});
