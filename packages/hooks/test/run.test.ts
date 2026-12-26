/** The hooks around a whole run: its begin, the words of the user, its end (plan §12, H5). Everything but the model is real. */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Cancelled } from "@harness/runtime";
import { afterEach, describe, expect, it } from "vitest";
import { SessionMessages } from "../../runtime/src/interaction/messages.ts";
import { saidIn } from "../../runtime/test/support/kernel-run.ts";
import { args, call, calls } from "../../runtime/test/support/replay.ts";
import { commandCheck } from "../../tools/test/support/checks.ts";
import { compactionSteps } from "../src/compaction.ts";
import { type Act, allow, ask, deny, modify, out, program, waits } from "./support/acts.ts";
import { END, endRuns, type Given, hooked, type Parts, standing } from "./support/run.ts";
import { hooksOf, loseCommand, never, type TestHook } from "./support/world.ts";

afterEach(endRuns, 60_000);

const everywhere = (act: Act = allow()): TestHook[] =>
  (
    ["SessionStart", "UserPromptSubmit", "PreToolUse", "PostToolUse", "Stop", "OnError"] as const
  ).map((event) => ({ hook_id: `on-${event}`, event, security: false, act }));

const write = calls(call("e1", "write"), args({ path: "src/a.md", text: "α" }));
const read = calls(call("r1", "read"), args({ path: "note.md" }));
/** Nothing makes this check good. */
const FAILS = { acceptance_checks: [commandCheck("cat nowhere.md")] };

/** The states that the run went through, and what it did, as the record of the kernel has it. */
async function linesOf({ at }: Parts): Promise<string[]> {
  const { events } = await at.system.call("run.events", {
    ...{ run_id: at.contract.run_id, after_seq: 0, limit: 500 },
  });
  return events
    .filter(({ event_type }) => event_type !== "token_delta")
    .map(({ event_type, payload }) => {
      const { phase, tool, ok, state, code, terminal_state } = payload as Record<string, unknown>;
      const parts = [event_type, phase, tool, ok, code, state ?? terminal_state];
      return parts.filter((part) => part !== undefined).join(" ");
    });
}

describe("a run", () => {
  it("asks its hooks at the begin, for the task, around each call and at the end", async () => {
    const { events, result, runner, log, at } = await hooked(everywhere(), { turns: [write, END] });
    expect(events).toEqual([
      "SessionStart",
      "UserPromptSubmit",
      "PreToolUse",
      "PostToolUse",
      "Stop",
    ]);
    const [session, prompt, , , stop] = runner.asked.map(({ input }) => input);
    expect(session?.arguments).toEqual({ source: "start", mode: "accept_edits" });
    expect(prompt).toMatchObject({
      prompt: "Διόρθωσε τη σημείωση.",
      arguments: { source: "goal" },
    });
    expect(stop?.arguments).toEqual({ state: "succeeded" });
    expect(result).toMatchObject({ refused: null, receipt: { terminal_state: "succeeded" } });
    expect(log.records.map(({ turn }) => turn)).toEqual([0, 0, 1, 1, 2]);
    expect(result.flagsFired).toEqual({});
    expect(readFileSync(join(at.root, "src/a.md"), "utf8")).toBe("α");
  });

  it("without hooks is the same as without this package", async () => {
    const plain = await hooked([]);
    expect(plain.result.receipt.terminal_state).toBe("succeeded");
    expect(await linesOf(plain)).toEqual([
      "status started running",
      "status input",
      "status input",
      "status request",
      "status answer",
      "status verifying verifying",
      "status check",
      "done succeeded",
    ]);
  });

  it("that failed asks OnError and then Stop, before the receipt", async () => {
    const { runner, at } = await hooked(everywhere(), { contract: FAILS });
    const last = runner.asked.slice(-2).map(({ input }) => [input.event, input.arguments]);
    const facts = { state: "failed", reason: "check_failed" };
    expect(last).toEqual([
      ["OnError", facts],
      ["Stop", facts],
    ]);
    const run = await at.system.call("run.get", { run_id: at.contract.run_id });
    expect(run.receipt?.state_reason).toBe("check_failed");
  });

  it("asks around the tools only once when the host asks by itself", async () => {
    const { events } = await hooked(everywhere(), { turns: [read, END] });
    expect(events).toEqual([
      "SessionStart",
      "UserPromptSubmit",
      "PreToolUse",
      "PostToolUse",
      "Stop",
    ]);
  });
});

describe("a refusal at the begin", () => {
  const cases: [string, TestHook][] = [
    ["of the session", { hook_id: "no", event: "SessionStart", act: deny("όχι τώρα") }],
    ["of the task", { hook_id: "no", event: "UserPromptSubmit", act: deny("όχι τώρα") }],
    [
      "by a question without a person",
      { hook_id: "no", event: "UserPromptSubmit", act: ask("όχι τώρα") },
    ],
  ];
  it.each(cases)("%s ends the run, and no model sees a word", async (_name, hook) => {
    const { result, bodies, payloads, events } = await hooked([hook, ...everywhere()]);
    expect(bodies).toEqual([]);
    expect(result.refused).toContain("όχι τώρα");
    expect(result.receipt).toMatchObject({
      terminal_state: "cancelled",
      state_reason: "hook_denied",
    });
    expect(await payloads("run_refused")).toEqual([
      { phase: "run_refused", reason: result.refused },
    ]);
    expect(events.at(-1)).toBe("Stop");
    expect(result.flagsFired).toEqual({ "hooks.enabled": 1 });
  });

  it("comes also from a security hook that crashed, and not from another one", async () => {
    const event = "UserPromptSubmit";
    const guard = await hooked([{ hook_id: "guard", event, act: "process.exitCode = 1;" }]);
    expect(guard.bodies).toEqual([]);
    expect(guard.result.receipt.state_reason).toBe("hook_denied");
    const helper = await hooked([{ hook_id: "helper", event, security: false, act: out("no") }]);
    expect(helper.result.receipt.terminal_state).toBe("succeeded");
    expect(helper.problems).toHaveLength(1);
  });

  it("does not happen when the person says yes", async () => {
    const hook: TestHook = { hook_id: "ask", event: "UserPromptSubmit", act: ask() };
    // stands in: a person who answers the question
    const asker = { ask: async () => true };
    const { result } = await hooked([hook], { options: { asker } });
    expect(result).toMatchObject({ refused: null, receipt: { terminal_state: "succeeded" } });
  });

  it("happens when the record of the hooks cannot be written", async () => {
    const { result, bodies } = await hooked(everywhere(), {
      prepare: ({ runner, loseConnection }) => {
        // The hook has answered, and then the way of its record to the kernel is gone.
        runner.afterwards = loseConnection;
      },
    });
    expect(bodies).toEqual([]);
    expect(result.refused).toContain("could not be asked");
    expect(result.receipt.state_reason).toBe("hook_denied");
  });
});

describe("new words of the user", () => {
  const noSecrets: TestHook = {
    hook_id: "words",
    event: "UserPromptSubmit",
    act: `if (input.prompt.includes("κωδικός")) { ${deny("ένας κωδικός")} } else { ${allow()} }`,
  };

  it("pass the hooks before the model gets them, and a refused one is left out", async () => {
    const texts = [["πιο σύντομα", "ο κωδικός είναι 1234", ""]];
    const { bodies, payloads, runner } = await hooked([noSecrets], {
      turns: [read, END],
      deps: { steering: async () => texts.shift() ?? [] },
    });
    const all = bodies.join("\n");
    expect(all).toContain("πιο σύντομα");
    expect(all).not.toContain("1234");
    expect(await payloads("prompt_refused")).toEqual([
      { phase: "prompt_refused", reason: "the hook words: ένας κωδικός" },
    ]);
    const sources = runner.asked.map(({ input }) => input.arguments);
    expect(sources).toEqual([{ source: "goal" }, { source: "steering" }, { source: "steering" }]);
  });

  it("pass them also when they waited for the run, and a refused one waits no more", async () => {
    const line: { messages?: SessionMessages; run?: string } = {};
    const waiting = async () => (await line.messages?.inboxOf(line.run ?? "")()) ?? [];
    const sent: string[] = [];
    const { at, bodies, payloads, runner } = await hooked([noSecrets], {
      turns: [write, END],
      prepare: ({ at }) => {
        line.run = at.contract.run_id;
        line.messages = new SessionMessages(at.system, at.contract.session_id);
      },
      deps: {
        inbox: async () => {
          for (const text of ["ο κωδικός είναι 1234", "πιο σύντομα"].filter(
            (one) => !sent.includes(one),
          )) {
            sent.push(text);
            await line.messages?.steer(line.run ?? "", text, `key-${sent.length}`);
          }
          return waiting();
        },
      },
    });
    const all = bodies.join("\n");
    expect(all).toContain("πιο σύντομα");
    expect(all).not.toContain("1234");
    expect(await payloads("prompt_refused")).toEqual([
      {
        phase: "prompt_refused",
        reason: "the hook words: ένας κωδικός",
        delivers: expect.any(String),
      },
    ]);
    expect(await waiting()).toEqual([]);
    // The line is looked at before each request and each change, and the hook hears each message once.
    const asked = runner.asked.map(({ input }) => input.prompt);
    expect(asked).toEqual([at.contract.goal, "ο κωδικός είναι 1234", "πιο σύντομα"]);
    const { session_id } = at.contract;
    const entries = await saidIn(
      at.system,
      { session_id, project_id: at.contract.project.project_id },
      "steer",
    );
    expect(entries).toEqual(["πιο σύντομα"]);
  });
});

describe("a run that another worker left", () => {
  it("asks for the session again, and for the task only when no model has seen it", async () => {
    const early = await hooked(everywhere(), { killedAt: { phase: "started" } });
    expect(early.events.slice(0, 2)).toEqual(["SessionStart", "UserPromptSubmit"]);
    expect(early.runner.asked[0]?.input.arguments).toMatchObject({ source: "start" });

    const late = await hooked(everywhere(), { killedAt: { phase: "request" } });
    expect(late.events).toEqual(["SessionStart", "Stop"]);
    expect(late.runner.asked[0]?.input.arguments).toMatchObject({ source: "resume" });
  });

  it("has its hooks after the open effects of the other worker are known", async () => {
    const states: string[] = [];
    const { result, at } = await hooked([{ hook_id: "a", event: "SessionStart", act: allow() }], {
      before: [write],
      // It dies after the file is there and before anybody has written that down.
      killedAt: { step: "settle", target: "src/a.md" },
      prepare: ({ runner, at: world }) => {
        runner.meanwhile = async () => {
          const { run_id } = world.contract;
          states.push((await world.system.call("run.get", { run_id })).state);
        };
      },
    });
    expect(states).toEqual(["running"]);
    expect(readFileSync(join(at.root, "src/a.md"), "utf8")).toBe("α");
    expect(result.receipt.terminal_state).toBe("succeeded");
  });
});

describe("the end of a run", () => {
  it("has its hooks also after a cancel, and keeps the reason of the user", async () => {
    const signal = AbortSignal.abort(new Cancelled("user_pressed_stop"));
    const { events, result } = await hooked(everywhere(), { deps: { signal } });
    expect(events).toEqual(["Stop"]);
    expect(result.refused).toBeNull();
    expect(result.receipt.state_reason).toBe("user_pressed_stop");
  });

  it("leaves its hooks out when the deadline is too near, and says so", async () => {
    const deadline_utc = new Date(Date.now() + 8_400).toISOString();
    const { events, problems, result } = await hooked(everywhere(), { contract: { deadline_utc } });
    expect(events).not.toContain("Stop");
    expect(problems.at(-1)?.text).toContain("deadline");
    expect(result.receipt.state_reason).toBe("deadline");
  });

  it("stops its hooks after ten seconds and still has a receipt", async () => {
    const begin = Date.now();
    const { result, problems } = await hooked([
      { hook_id: "slow", event: "Stop", security: false, timeout_ms: 60_000, act: waits() },
      { hook_id: "slow-too", event: "Stop", security: false, act: allow() },
    ]);
    expect(Date.now() - begin).toBeGreaterThanOrEqual(10_000);
    expect(result.receipt.terminal_state).toBe("succeeded");
    expect(problems.at(-1)?.text).toContain("ERR_HOOK_STOPPED");
  });

  it("says so when the hooks of a failure leave no time for those of the end", async () => {
    const deadline_utc = new Date(Date.now() + 22_000).toISOString();
    const { events, problems, result } = await hooked(
      [
        { hook_id: "slow", event: "OnError", security: false, timeout_ms: 60_000, act: waits() },
        { hook_id: "bye", event: "Stop", security: false, act: allow() },
      ],
      { contract: { ...FAILS, deadline_utc } },
    );
    expect(events).toEqual(["OnError"]);
    expect(problems.at(-1)).toMatchObject({ hook_id: null, event: "Stop" });
    expect(result.receipt.state_reason).toBe("check_failed");
  });

  /** Whoever watches this hook is killed, so the kernel cannot say how it ended. */
  const losing = (more: Given = {}): Given => ({
    ...more,
    rules: (rules) => void rules.command("allow", program("lost")),
    prepare: ({ runner, at }) => {
      runner.meanwhile = (id) => (id === "lost" ? loseCommand(at.home) : undefined);
    },
  });
  const lost = (event: NonNullable<TestHook["event"]>): TestHook => ({
    ...{ hook_id: "lost", event, security: false, timeout_ms: 60_000 },
    command: [...program("lost")],
  });
  const OPEN = [{ kind: "process_exec", state: "unknown" }];

  it.each([
    ["a success is none any more", undefined, "failed", "effect_unknown"],
    [
      "another end keeps its reason",
      new Cancelled("user_pressed_stop"),
      "cancelled",
      "user_pressed_stop",
    ],
  ])(
    "names the effect of a last hook whose end nobody knows: %s",
    async (_name, why, state, reason) => {
      const deps = why === undefined ? {} : { signal: AbortSignal.abort(why) };
      const { result } = await hooked([lost("Stop")], losing({ deps }));
      expect(result.receipt).toMatchObject({
        terminal_state: state,
        state_reason: reason,
        outstanding_effects: OPEN,
      });
    },
  );

  it.each(["SessionStart", "UserPromptSubmit", "PreToolUse", "PostToolUse"] as const)(
    "comes with a receipt also when nobody knows how a hook of %s ended",
    async (event) => {
      const { result, log } = await hooked([lost(event)], losing({ turns: [write, END] }));
      expect(result.receipt).toMatchObject({
        terminal_state: "failed",
        state_reason: "effect_unknown",
        outstanding_effects: OPEN,
      });
      expect(log.records).toMatchObject([{ execution: { hook_id: "lost", status: "crash" } }]);
    },
  );

  it("comes with a receipt also when the tool before a lost hook did nothing", async () => {
    const looks = calls(call("b1", "bash"), args({ command: "ls nowhere" }));
    const { result, payloads } = await hooked(
      [lost("PostToolUse")],
      losing({ turns: [looks, END] }),
    );
    expect(await payloads("tool_result")).toMatchObject([{ ok: false }]);
    expect(result.receipt).toMatchObject({
      terminal_state: "failed",
      state_reason: "effect_unknown",
      outstanding_effects: OPEN,
    });
  });

  it("goes on after a hook that crashed and left nothing open", async () => {
    const hook: TestHook = {
      ...{ hook_id: "broken", event: "PostToolUse", security: false },
      act: 'throw new Error("χάλασε");',
    };
    const { result, log } = await hooked([hook], { turns: [write, END] });
    expect(result.receipt.terminal_state).toBe("succeeded");
    expect(log.records).toMatchObject([{ execution: { hook_id: "broken", status: "crash" } }]);
  });

  it("asks no hook when somebody else has ended the run", async () => {
    const { events, result } = await hooked(
      [{ hook_id: "a", event: "SessionStart", security: false, act: allow() }, ...everywhere()],
      {
        prepare: ({ runner, at, store }) => {
          runner.afterwards = async () => {
            const { run_id } = at.contract;
            await at.owner.call("run.cancel", { command_id: "cmd-cancel", run_id });
            // The worker hears of it from the kernel.
            while (!store.interrupted.aborted) await new Promise((done) => setTimeout(done, 5));
          };
        },
      },
    );
    expect(events).toEqual(["SessionStart"]);
    expect(result.receipt.state_reason).toBe("user_cancelled");
  });
});

describe("a compaction", () => {
  const steps = async (all: TestHook[]) => {
    const at = await standing();
    const test = await hooksOf(at, all);
    const step = compactionSteps(test.hooks, at.contract, 12, never);
    for (const name of ["started", "summarized", "handoff-saved", "compared", "recorded"]) {
      await step(name);
    }
    return test;
  };

  it("has one hook before anything is stored and one after everything is", async () => {
    const { runner, log } = await steps([
      { hook_id: "pre", event: "PreCompact", security: false, act: allow() },
      { hook_id: "post", event: "PostCompact", security: false, act: allow() },
    ]);
    expect(runner.asked.map(({ input }) => [input.event, input.arguments])).toEqual([
      ["PreCompact", { turn: 12 }],
      ["PostCompact", { turn: 12 }],
    ]);
    expect(log.executions(12)).toHaveLength(2);
  });

  it("does not happen when a hook refuses, asks or is a guard that fails", async () => {
    const event = "PreCompact";
    for (const act of [deny(), ask(), out("no"), modify({ turn: 1 })]) {
      await expect(steps([{ hook_id: "pre", event, act }])).rejects.toMatchObject({
        code: "ERR_HOOK_DENIED",
      });
    }
    await steps([{ hook_id: "pre", event, security: false, act: out("no") }]);
    await steps([{ hook_id: "post", event: "PostCompact", security: false, act: out("no") }]);
  });
});
