/** One start of an external worker (plan §8.6): the record it leaves, what counts as its work, and what never does. */
import { MemoryRunStore, type TaskContract } from "@harness/runtime";
import type { Answer, CommandAsk, CommandEnd } from "@harness/tools";
import { ToolError } from "@harness/tools";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { measuresIn } from "../../src/external/measure.ts";
import { workOutside } from "../../src/external/run.ts";
import { workerOf } from "../../src/external/workers.ts";
import { git, put, Site } from "../support/site.ts";

let site: Site;
let folder: string;
let base: string;
beforeEach(async () => {
  site = await Site.open();
  folder = site.stage.folder;
  for (const name of ["src/a.ts", "test/a.test.ts", "package.json", "check.sh"])
    put(folder, name, "πριν\n");
  git(folder, "add", ".");
  git(folder, "commit", "--quiet", "-m", "files");
  base = git(folder, "rev-parse", "HEAD").trim();
});
afterEach(() => site.close());

const ENDED: CommandEnd = {
  ...{ end: "exited", code: 0, left_behind: 0, duration_ms: 2_000, effect_id: "e1" },
  stdout: { sha256: "a".repeat(64), bytes: 0, is_redacted: false },
  stderr: { sha256: "b".repeat(64), bytes: 0, is_redacted: false },
};
const answers = (result: string, more: object = {}) =>
  JSON.stringify({ type: "result", is_error: false, result, ...more });

type Check = TaskContract["acceptance_checks"][number];
const TEST: Check = {
  ...{ check_id: "t", description: "τεστ", target: "true", required: true },
  kind: "command",
};
/** A part without a check of its own has only this one. */
const PERSON: Check = { ...TEST, check_id: "person", kind: "person", required: false };

interface Scene {
  /** What the program does in its folder. */
  readonly does?: () => void;
  readonly end?: Partial<CommandEnd>;
  readonly stdout?: string;
  readonly stderr?: string;
  readonly scope?: string[];
  readonly checks?: TaskContract["acceptance_checks"];
  readonly check?: "passed" | "failed";
  readonly verdict?: "allow" | "ask" | "deny";
  readonly answer?: Answer;
  readonly throws?: Error;
  /** Why its owner does not let it begin now. */
  readonly notReady?: string;
  readonly order?: string;
  readonly caps?: TaskContract["caps"];
  readonly store?: MemoryRunStore;
  readonly signal?: AbortSignal;
}

function contractFor({
  scope = ["src"],
  checks = [PERSON],
  caps = {},
  order,
}: Scene): TaskContract {
  return {
    ...{ run_id: "r1", session_id: "s1", base_revision: base, contract_revision: 1 },
    project: { project_id: "p", root: folder, display_name: "Έργο" },
    ...{ goal: order ?? "Άλλαξε το a", acceptance_checks: checks, mode: "worktree" },
    ...{ editable_scope: scope, tool_classes: ["shell"] },
    ...{ privacy: { local_only: false, allowed_providers: ["external-claude"] }, caps },
  };
}

async function start(scene: Scene) {
  const contract = contractFor(scene);
  const store = scene.store ?? new MemoryRunStore(contract);
  const started: CommandAsk[] = [];
  const asked: unknown[] = [];
  const texts = [scene.stdout ?? answers("Έτοιμο."), scene.stderr ?? ""].map((one) =>
    Buffer.from(one),
  );
  const [stdout = Buffer.of(), stderr = Buffer.of()] = texts;
  const worked = await workOutside({
    ...{ contract, store, worker: workerOf("claude"), commands: ["sh check.sh"] },
    ready: async () =>
      scene.notReady === undefined
        ? { program: "/opt/x/claude", node: null, mostMs: 60_000 }
        : { refused: scene.notReady },
    checks: {
      run: async ({ check_id }) => ({ check_id, outcome: scene.check ?? "passed", detail: "x" }),
    },
    kernel: {
      check: async () => ({ verdict: scene.verdict ?? "ask", reason: "ο κανόνας" }) as never,
      command: async (ask) => {
        started.push(ask);
        if (scene.throws) throw scene.throws;
        scene.does?.();
        return {
          ...{ ...ENDED, ...scene.end },
          stdout: { ...ENDED.stdout, bytes: stdout.length },
          stderr: { ...ENDED.stderr, bytes: stderr.length },
        };
      },
      blob: async (sha256, offset, length) => {
        const bytes = sha256 === ENDED.stdout.sha256 ? stdout : stderr;
        return { bytes: bytes.subarray(offset, offset + length), total: bytes.length };
      },
    },
    approver: {
      ask: async (question) => {
        asked.push(question);
        return scene.answer ?? { yes: true, approvalId: "ap1" };
      },
    },
    signal: scene.signal ?? new AbortController().signal,
  });
  const evidence = store.events
    .map(({ payload }) => payload as Record<string, unknown>)
    .find(({ phase, step }) => phase === "external" && step === "ended");
  return { ...worked, store, started, asked, evidence };
}
const changes =
  (name = "src/a.ts", text = "μετά\n") =>
  () =>
    put(folder, name, text);
describe("a worker that has done something", () => {
  it("leaves its diff and its evidence, and the run ends as our checks say", async () => {
    const { receipt, answer, why, evidence, started, asked, store } = await start({
      does: changes(),
      checks: [TEST],
      stdout: answers("Το άλλαξα.", { total_cost_usd: 0.5, usage: { input_tokens: 7 } }),
    });
    expect([receipt.terminal_state, answer, why]).toEqual(["succeeded", "Το άλλαξα.", null]);
    expect(evidence).toMatchObject({
      ...{ worker: "claude", program: "/opt/x/claude", end: "exited", code: 0, left_behind: 0 },
      ...{ files: ["src/a.ts"], effect_id: "e1" },
      reported_by_worker: { input_tokens: 7, output_tokens: null, cost_usd: 0.5 },
      stdout: { evidence: `evidence://${"a".repeat(64)}`, is_redacted: false },
    });
    const diff = await store.read((evidence?.message ?? []) as string[]);
    expect(diff).toContain("+μετά");
    // One command, with the yes of a person for exactly it.
    expect(started).toHaveLength(1);
    expect(started[0]).toMatchObject({ approvalId: "ap1", wallMs: 60_000 });
    expect(started[0]?.request).toMatchObject({ permission: "process_exec", tool_class: "shell" });
    expect(asked).toHaveLength(1);
  });

  it("has used something, and what it says about that is no number of ours", async () => {
    const { receipt } = await start({
      does: changes(),
      stdout: answers("Έτοιμο.", { total_cost_usd: 0.5 }),
    });
    expect(receipt.usage).toMatchObject({ output_tokens: null, cost_usd: null });
  });

  it("does not succeed by its word or its exit code when a check says no", async () => {
    const { receipt, why } = await start({
      ...{ does: changes(), checks: [TEST], check: "failed" },
      stdout: answers("Όλα τα τεστ περνούν!"),
    });
    expect(receipt).toMatchObject({ terminal_state: "failed", state_reason: "check_failed" });
    expect(why).toBeNull();
  });

  it("does not fail by its exit code either, when the checks pass", async () => {
    const { receipt } = await start({ does: changes(), checks: [TEST], end: { code: 3 } });
    expect(receipt.terminal_state).toBe("succeeded");
  });
});

describe("the order of a worker", () => {
  it("has the words of the part whole, and what nobody else tells such a program", async () => {
    const { started } = await start({ does: changes() });
    const { command } = (started[0]?.request ?? {}) as { command?: { argv?: string[] } };
    const order = command?.argv?.find((word) => word.includes("Άλλαξε το a")) ?? "";
    expect(order.startsWith("Άλλαξε το a\n\n")).toBe(true);
    for (const words of ["nobody can answer", "Do not commit", "no network", "is not taken"])
      expect(order).toContain(words);
  });
});

describe("a worker whose work does not count", () => {
  const never = { again: false };
  it.each<[string, Scene, RegExp, { again: boolean }?]>([
    ["hangs", { does: changes(), end: { end: "deadline", code: null } }, /ended after 1 min/],
    ["floods", { does: changes(), end: { end: "output_limit", code: null } }, /more than 8 MiB/],
    ["dies", { does: changes(), end: { end: "signal", code: null } }, /it has died/],
    ["does nothing", { stdout: answers("Έτοιμο!") }, /has changed nothing/],
    [
      "is not there",
      { end: { code: 127 }, stdout: "", stderr: "sh: δεν υπάρχει" },
      /was not found/,
      never,
    ],
    [
      "wants to sign in",
      { stdout: answers("Not logged in · Please run /login", { is_error: true }) },
      /wants to sign in/,
      never,
    ],
    ["asks for a password", { stdout: "Password: ", end: { code: 1 } }, /wants to sign in/, never],
  ])("because it %s", async (_what, scene, reason, { again: isWorthIt } = { again: true }) => {
    const { receipt, why, again } = await start(scene);
    expect([receipt.terminal_state, again]).toEqual(["failed", isWorthIt]);
    expect(why).toMatch(reason);
  });

  it.each<[string, () => void, string]>([
    ["changes a test", () => put(folder, "test/a.test.ts", "expect(1)"), "test/a.test.ts"],
    ["takes a test away", () => git(folder, "rm", "-q", "test/a.test.ts"), "test/a.test.ts"],
    ["changes how the tests run", () => put(folder, "package.json", "{}"), "package.json"],
    ["brings its own settings of the tests", () => put(folder, "conftest.py", "x"), "conftest.py"],
    ["changes the script of a check", () => put(folder, "check.sh", "exit 0"), "check.sh"],
  ])("because it %s", async (_what, does, name) => {
    const { receipt, why } = await start({ does, scope: ["."], checks: [TEST] });
    expect(receipt.state_reason).toBe("external_changed_checks");
    expect(why).toContain(name);
  });

  it.each([[["src", "test"]], [["test/a.test.ts"]]])(
    "unless the part names these very files: %j",
    async (scope) => {
      const { receipt } = await start({ does: changes("test/a.test.ts"), scope });
      expect(receipt.terminal_state).toBe("succeeded");
    },
  );

  it("and a new test takes nothing away, so it counts as work", async () => {
    const { receipt } = await start({ does: changes("src/b.test.ts") });
    expect(receipt.terminal_state).toBe("succeeded");
  });
});

/** What the record says about a start that did not happen. */
const refusalIn = ({ events }: MemoryRunStore): unknown =>
  events
    .map(({ payload }) => payload as Record<string, unknown>)
    .find(({ step }) => step === "refused")?.why;

describe("a start that never happens", () => {
  it.each<[string, Scene, RegExp]>([
    ["the rules say no", { verdict: "deny" }, /ο κανόνας/],
    ["nobody says yes", { answer: { yes: false, reason: "κανείς εδώ" } }, /κανείς εδώ/],
    ["its owner has switched it off", { notReady: "claude is not switched on" }, /not switched on/],
    ["its order is too long", { order: "α".repeat(40_000) }, /too long/],
  ])("because %s", async (_what, scene, reason) => {
    const { started, receipt, why, again, store } = await start(scene);
    expect([started, again]).toEqual([[], false]);
    expect([receipt.terminal_state, receipt.state_reason]).toEqual(["failed", "external_refused"]);
    expect(why).toMatch(reason);
    expect(refusalIn(store)).toBe(why);
    // Nothing was used, and that is known.
    expect(receipt.usage).toMatchObject({ output_tokens: 0, cost_usd: 0 });
  });

  it("or one that the kernel refuses is told with its words, and an end that nobody knows stays open", async () => {
    const refused = await start({ throws: new ToolError("ERR_DENIED", "όχι εδώ", "none") });
    expect(refused.why).toContain("όχι εδώ");
    const unknown = await start({ throws: new ToolError("ERR_DEADLINE", "χάθηκε", "unknown") });
    expect(unknown.receipt.state_reason).toBe("effect_unknown");
  });
});

describe("the time of a worker", () => {
  it("is at most half of what the task has left, so that somebody else can still do the part", async () => {
    const { started } = await start({ does: changes(), caps: { max_wall_ms: 60_000 } });
    expect(started[0]?.wallMs).toBeLessThanOrEqual(27_000);
    expect(started[0]?.wallMs).toBeGreaterThan(20_000);
  });

  it("ends with the task: a cancel of the task is no failure of the part", async () => {
    const stop = new AbortController();
    const { receipt } = await start({
      ...{ signal: stop.signal, end: { end: "stopped", code: null } },
      does: () => stop.abort(new Error("cancelled")),
    });
    expect(receipt.terminal_state).toBe("cancelled");
  });
});

describe("a worker whose program was killed", () => {
  it("is not started a second time in the same run, and what it did is not taken as done", async () => {
    const scene: Scene = { does: changes() };
    const store = new MemoryRunStore(contractFor(scene));
    const write = store.append.bind(store);
    store.append = async (event) => {
      const { step } = event.payload as { step?: string };
      if (step === "ended") throw new Error("the program is gone");
      return write(event);
    };
    await expect(start({ ...scene, store })).rejects.toThrow("the program is gone");
    const after = await start({ ...scene, store: store.takeOver() });
    expect(after.started).toEqual([]);
    expect(after.receipt).toMatchObject({ terminal_state: "failed", state_reason: "external_cut" });
    expect(after.why).toContain("was gone");
    expect(after.receipt.usage.cost_usd).toBeNull();
  });
});

describe("the files by which work is measured", () => {
  it.each([
    ...["tests/x.py", "src/x_test.go", "src/__tests__/x.js", "a/b.spec.tsx", "test_x.py"],
    ...["Tests/AppTests/Helpers.swift", "Spec/x.rb", "pkg/testdata/golden.txt"],
    ...["src/FooTest.java", "spec/x.rb", "src/__snapshots__/x.snap", ".github/workflows/ci.yml"],
    ...["vitest.config.ts", "sub/pytest.ini", "Makefile", "Cargo.toml", "δοκιμές/x.test.ts"],
  ])("have %s among them", (file) => {
    expect(measuresIn({ files: [file], existed: [file], scope: ["."], commands: [] })).toEqual([
      file,
    ]);
  });

  it.each([
    "src/latest.ts",
    "src/Latest.java",
    "src/contest/a.ts",
    "docs/testing-guide.md",
    "src/inspect.ts",
  ])("do not have %s among them", (file) => {
    expect(measuresIn({ files: [file], existed: [file], scope: ["."], commands: [] })).toEqual([]);
  });

  it("have the program that a check starts, and not the files that it only looks at", () => {
    const commands = ["./ci/verify.sh fast && node tools/check.mjs", "grep -q καλό src/x.txt"];
    const files = ["ci/verify.sh", "tools/check.mjs", "src/x.txt"];
    expect(measuresIn({ files, existed: files, scope: ["."], commands })).toEqual([
      "ci/verify.sh",
      "tools/check.mjs",
    ]);
  });
});
