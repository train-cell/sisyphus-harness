/**
 * An act that was refused only because nobody could say yes counts as chosen by the model (D47). `uses` and `didWork` count it,
 * `avoids` and `leaves` count it as before. The data is what the record of a run gives the learner, written out by hand.
 */
import { describe, expect, it } from "vitest";
import type { Act, Round } from "../../src/learning/history.ts";
import { holds } from "../../src/learning/judge.ts";
import { type LessonTest, passes } from "../../src/learning/trial.ts";

/** A command or a write that the kernel refused, with the code that the tools give it. */
const refusedFor = (code: string, target: string, extra: Partial<Act> = {}): Act => ({
  kind: "command",
  tool: "bash",
  target,
  text: "",
  ok: false,
  code,
  turn: 1,
  ...extra,
});

/** Refused only because nobody could say yes: marked. */
const unasked = (target: string, extra: Partial<Act> = {}): Act =>
  refusedFor("ERR_NOBODY_TO_ASK", target, { unasked: true, ...extra });

/** Refused by a person who said no: not marked, so it did not work and is not chosen for `uses`. */
const refusedByPerson = (target: string): Act => refusedFor("ERR_APPROVAL_DENIED", target);

const done = (acts: Act[]): Pick<Round, "acts" | "answer" | "failures" | "ended"> => ({
  acts,
  answer: "",
  failures: 1,
  ended: "succeeded",
});

describe("a command that nobody could allow", () => {
  it("counts for uses, as the command the model chose", () => {
    const uses = { kind: "uses", term: "pnpm", places: ["command"] } as const;
    expect(holds(uses, done([unasked("pnpm install")]))).toBe(true);
    expect(holds(uses, done([refusedByPerson("pnpm install")]))).toBe(false);
  });

  it("counts for didWork, so that a request which needs work is passed by the work that was chosen", () => {
    const test: LessonTest = { test_id: "t", request: "install", needs_work: true, expects: [] };
    expect(passes(test, done([unasked("pnpm install")]))).toBe(true);
    expect(passes(test, done([refusedByPerson("pnpm install")]))).toBe(false);
  });

  it("still counts for avoids, so the name it had is in the work, as before", () => {
    const avoids = { kind: "avoids", term: "npm", places: ["command"], but: null } as const;
    expect(holds(avoids, done([unasked("npm install")]))).toBe(false);
    expect(holds(avoids, done([unasked("pnpm install")]))).toBe(true);
  });

  it("still counts for leaves, so a refused write to the path is a change of it, as before", () => {
    const leaves = { kind: "leaves", path: "package-lock.json" } as const;
    const write = unasked("package-lock.json", { kind: "write", tool: "write", text: "{}" });
    expect(holds(leaves, done([write]))).toBe(false);
    expect(holds(leaves, done([unasked("ls")]))).toBe(true);
  });
});
