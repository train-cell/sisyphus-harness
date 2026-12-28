/** A command that the person types with `!` (M1.9): the tool `bash` with the rules and the questions of the run, the real kernel and sandbox, and
 * no model that asks for it. */
import { afterEach, describe, expect, it } from "vitest";
import type { Question } from "../src/run/approver.ts";
import { removeFolders, world } from "./support/world.ts";

afterEach(removeFolders);

const SAYS = "$| = 1;\nprint qq(hallo\\n);\n";

describe("a command of the person", () => {
  it("runs as the tool bash runs it for the model: in the sandbox, with the rules of the run, and its outcome says how it ended", async () => {
    const at = await world({ files: { "say.pl": SAYS } });
    at.rules.command("allow", ["perl", "say.pl"]);
    const done = await at.tools.ofPerson({ command: "perl say.pl" }, new AbortController().signal);
    expect({ ok: done.ok, effect: done.effect }).toEqual({ ok: true, effect: "done" });
    expect(done.text).toMatch(/^\[exit 0, \d+\.\d s\]\nhallo$/);
    expect(at.kernel.commands).toEqual([
      {
        request: {
          permission: "process_exec",
          tool_class: "shell",
          command: { shell: "perl say.pl" },
        },
        wallMs: 120_000,
      },
    ]);
  });

  it("a command that the rules refuse does not run, and nobody is asked", async () => {
    const asked: Question[] = [];
    const at = await world({
      files: { "say.pl": SAYS },
      // stands in: the person at the screen, who is asked and says no, so that the test sees whether the question came.
      approver: {
        ask: async (question) => {
          asked.push(question);
          return { yes: false, reason: "no" };
        },
      },
    });
    at.rules.command("deny", ["perl", "say.pl"]);
    const done = await at.tools.ofPerson({ command: "perl say.pl" }, new AbortController().signal);
    expect(done.ok).toBe(false);
    expect({ asked: asked.length, ran: at.kernel.commands.length }).toEqual({ asked: 0, ran: 0 });
  });

  it("a command that the rules leave to a person is put to that person as the command of the tool bash, and runs only with a yes", async () => {
    const asked: Question[] = [];
    const at = await world({
      files: { "say.pl": SAYS },
      // stands in: the person at the screen, who is asked and says no, so that the test sees whether the question came.
      approver: {
        ask: async (question) => {
          asked.push(question);
          return { yes: false, reason: "not now" };
        },
      },
    });
    at.rules.command("ask", ["perl", "say.pl"]);
    const done = await at.tools.ofPerson({ command: "perl say.pl" }, new AbortController().signal);
    expect(done.ok).toBe(false);
    expect(asked.map(({ tool, request }) => ({ tool, shell: request?.command?.shell }))).toEqual([
      { tool: "bash", shell: "perl say.pl" },
    ]);
    expect(at.kernel.commands).toEqual([]);
  });

  it("in a plan the command of the person is refused as the model's call is refused, and nothing runs", async () => {
    const at = await world({ files: { "say.pl": SAYS }, contract: { mode: "plan" } });
    at.rules.command("allow", ["perl", "say.pl"]);
    const asModel = await at.call("bash", { command: "perl say.pl" });
    const done = await at.tools.ofPerson({ command: "perl say.pl" }, new AbortController().signal);
    expect(asModel.ok).toBe(false);
    expect({ ok: done.ok, code: done.code, effect: done.effect }).toEqual({
      ok: false,
      code: asModel.code,
      effect: "none",
    });
    expect(at.kernel.commands).toEqual([]);
  });
});
