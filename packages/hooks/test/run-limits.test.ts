/** What a run loses by a hook that is slow, lost or cannot read: nothing (plan H5). */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Cancelled } from "@harness/runtime";
import { afterEach, describe, expect, it } from "vitest";
import { args, call, calls } from "../../runtime/test/support/replay.ts";
import { type Act, allow, deaf, deafWork, program, waits } from "./support/acts.ts";
import { mark } from "./support/processes.ts";
import { END, endRuns, type Given, hooked } from "./support/run.ts";
import { loseCommand, named, type TestHook } from "./support/world.ts";

afterEach(endRuns, 60_000);

const read = calls(call("r1", "read"), args({ path: "note.md" }));
const write = calls(call("e1", "write"), args({ path: "src/a.md", text: "α" }));
/** Its own limit is far away, so only the run can end it. */
const LONG = { timeout_ms: 60_000 };
const NAME = mark();

describe("words that no hook can read", () => {
  const texts = () => [["χαλασμένο 🦉".slice(0, -1), "π".repeat(1_000_001)]];
  const words = (security: boolean) =>
    hooked([{ hook_id: "words", event: "UserPromptSubmit", security, act: allow() }], {
      turns: [read, END],
      // Words that the model cannot take are not sent at all, and here only the hook is too small for them.
      contextWindow: 4_000_000,
      deps: {
        steering: (
          (left) => async () =>
            left.shift() ?? []
        )(texts()),
      },
    });

  it("reach the model when the hook is no guard, and the record has its failure", async () => {
    const { bodies, log, problems, payloads } = await words(false);
    expect(bodies.at(-1)).toContain("χαλασμένο");
    expect(bodies.at(-1)?.length).toBeGreaterThan(1_000_000);
    expect(await payloads("prompt_refused")).toEqual([]);
    const states = log.records.map(({ execution }) => execution.status);
    expect(states).toEqual(["ok", "invalid", "invalid"]);
    expect(problems).toHaveLength(2);
  });

  it("are refused by a guard", async () => {
    const { bodies, payloads } = await words(true);
    expect(bodies.at(-1)).not.toContain("χαλασμένο");
    expect(await payloads("prompt_refused")).toHaveLength(2);
  });
});

describe("a hook that does not end when it is told to", () => {
  /** The user stops the run while the hook runs. */
  const stopping = (more: Given = {}, before?: (home: string) => Promise<void>): Given => {
    const stop = new AbortController();
    return {
      ...more,
      deps: { signal: stop.signal, ...more.deps },
      prepare: ({ runner, at }) => {
        runner.meanwhile = async () => {
          await named(NAME);
          await before?.(at.home);
          stop.abort(new Cancelled("user_pressed_stop"));
        };
      },
    };
  };

  it("costs a finished change nothing: it stays confirmed, also for a tool that nobody can look at", async () => {
    const hook: TestHook = {
      ...{ hook_id: "deaf", event: "PostToolUse", security: false, act: deaf(NAME), ...LONG },
    };
    const { result, at, payloads, log } = await hooked([hook], stopping({ turns: [write, END] }));
    expect(readFileSync(join(at.root, "src/a.md"), "utf8")).toBe("α");
    const effects = (await at.effects()).filter(({ kind }) => kind === "file_write");
    expect(effects).toMatchObject([{ state: "confirmed" }]);
    expect(await payloads("tool_result")).toMatchObject([{ ok: true }]);
    expect(result.receipt).toMatchObject({
      state_reason: "user_pressed_stop",
      outstanding_effects: [],
    });
    expect(log.records).toMatchObject([{ execution: { hook_id: "deaf", status: "crash" } }]);
  });

  it.each(["SessionStart", "UserPromptSubmit"] as const)(
    "does not outlast the time of the run at %s",
    async (event) => {
      const deadline = Date.now() + 16_000;
      const { result, bodies } = await hooked(
        [{ hook_id: "deaf", event, security: false, act: deaf(NAME), ...LONG }],
        { contract: { deadline_utc: new Date(deadline).toISOString() } },
      );
      expect(bodies).toEqual([]);
      expect(result.refused).toBeNull();
      expect(result.receipt).toMatchObject({
        terminal_state: "budget_exhausted",
        state_reason: "deadline",
      });
      expect(Date.now()).toBeLessThan(deadline);
    },
  );

  it("does not outlast the time of the run while it looks at new words of the user", async () => {
    const texts = [["πιο σύντομα"]];
    const act: Act = `if (input.prompt === "πιο σύντομα") { ${deaf(NAME)} } else { ${allow()} }`;
    const begin = Date.now();
    const { result, runner } = await hooked(
      [{ hook_id: "deaf", event: "UserPromptSubmit", security: false, act, ...LONG }],
      {
        turns: [write, END],
        contract: { caps: { max_wall_ms: 6_000 } },
        deps: { steering: async () => texts.shift() ?? [] },
      },
    );
    expect(runner.asked).toHaveLength(2);
    expect(result.receipt.state_reason).toBe("time_limit");
    expect(Date.now() - begin).toBeLessThan(25_000);
  });

  it("sends no word to the model that its guard has not seen, when the time of the run is over", async () => {
    const { result, bodies } = await hooked(
      [{ hook_id: "obeys", event: "UserPromptSubmit", security: true, act: waits(), ...LONG }],
      { contract: { caps: { max_wall_ms: 3_000 } } },
    );
    expect(bodies).toEqual([]);
    expect(result.refused).toBeNull();
    expect(result.receipt.state_reason).toBe("time_limit");
  });

  it("is waited for before the receipt, because its effect can still be open", async () => {
    const words = program("deaf", deafWork(NAME));
    const hook: TestHook = {
      ...{ hook_id: "deaf", event: "PostToolUse", security: false, command: [...words], ...LONG },
    };
    // The kernel has lost sight of it and needs five seconds to end it. Nobody waits so long for its answer.
    const { result, log } = await hooked(
      [hook],
      stopping(
        { turns: [write, END], rules: (rules) => void rules.command("allow", words) },
        loseCommand,
      ),
    );
    expect(log.records[0]?.problem).toContain("did not end in time");
    expect(result.receipt).toMatchObject({
      state_reason: "user_pressed_stop",
      outstanding_effects: [{ kind: "process_exec", state: "unknown" }],
    });
  });
});

describe("a tool whose effect nobody knows", () => {
  it("is looked at by the runtime, and a hook after it that cannot run changes nothing of that", async () => {
    const event = "PostToolUse";
    // The first one could change something, and the kernel starts nothing of that kind until somebody has looked.
    const late = program("late", "exit 0;");
    const all: TestHook[] = [
      { hook_id: "late", event, security: false, command: [...late] },
      { hook_id: "later", event, security: false, act: allow() },
    ];
    const waiting = ["/usr/bin/perl", "-e", "sleep 60;"];
    const command = "/usr/bin/perl -e 'sleep 60;'";
    const { result, log, payloads } = await hooked(all, {
      turns: [calls(call("b1", "bash"), args({ command })), END],
      rules: (rules) => void rules.command("allow", waiting).command("allow", late),
      prepare: ({ at }) => {
        void loseCommand(at.home);
      },
    });
    expect(log.records).toMatchObject([
      { execution: { hook_id: "late", status: "crash" } },
      { execution: { hook_id: "later", status: "ok" } },
    ]);
    expect(await payloads("tool_result")).toMatchObject([
      { ok: false, code: "ERR_SANDBOX_TEARDOWN" },
    ]);
    // What the tool left open, and nothing of a hook.
    expect(result.receipt).toMatchObject({
      terminal_state: "failed",
      state_reason: "effect_unknown",
      outstanding_effects: [
        { kind: "process_exec", state: "unknown" },
        { kind: "tool_call", target: "bash", state: "unknown" },
      ],
    });
  });
});
