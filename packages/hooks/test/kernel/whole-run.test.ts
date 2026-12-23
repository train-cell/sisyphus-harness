/** A whole run with hooks: scripted answers of a model, real files, and the real kernel for the record and the sandbox. */
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { KernelRunStore } from "@harness/runtime";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { FolderHost } from "../../../runtime/test/support/folder-host.ts";
import {
  args,
  call,
  calls,
  closeReplays,
  replay,
  says,
  text,
} from "../../../runtime/test/support/replay.ts";
import { allowAll, passes } from "../../../runtime/test/support/task.ts";
import { type HookedResult, runWithHooks } from "../../src/run.ts";
import {
  approveDefault,
  approveScript,
  closeHooks,
  endScene,
  hooksFor,
  runOf,
  type Scene,
  scene,
} from "./support.ts";

let at: Scene;
const stores: KernelRunStore[] = [];
beforeAll(async () => {
  at = await scene();
}, 60_000);
afterEach(async () => {
  for (const store of stores.splice(0)) await store.close();
  closeHooks();
  await closeReplays();
}, 60_000);
afterAll(() => endScene(at), 60_000);

const SLOW = 180_000;

/** Says yes, and leaves the event in its reason. A task with a password in it is refused. */
const WATCH = `import { readFileSync } from "node:fs";
const { event, prompt = "" } = JSON.parse(readFileSync(0, "utf8"));
const action = prompt.includes("κωδικός") ? "deny" : "allow";
process.stdout.write(JSON.stringify({ action, reason: event }));`;

/** Takes the last line out of a text that is too long. */
const SHORTER = `import { readFileSync } from "node:fs";
const { arguments: values } = JSON.parse(readFileSync(0, "utf8"));
const lines = (values.text ?? "").split("\\n");
process.stdout.write(JSON.stringify(lines.length < 3 ? { action: "allow", reason: "κοντό" } : {
  action: "modify", reason: "δύο γραμμές φτάνουν",
  changed_arguments: { ...values, text: lines.slice(0, 2).join("\\n") },
}));`;

async function runTurns(goal: string, turns: unknown[]) {
  const { contract, grant } = await runOf(at, { goal });
  const { adapter, bodies } = await replay("anthropic", turns);
  const store = await KernelRunStore.connect({ appHome: at.home, grant });
  stores.push(store);
  const { hooks } = await hooksFor(at, grant.run);
  const result: HookedResult = await runWithHooks(
    contract,
    {
      provider: adapter,
      modelId: "replay-model",
      systemPrompt: "Είσαι βοηθός.",
      host: new FolderHost(at.project, join(at.folder, "writes.log")),
      gate: allowAll,
      checks: passes,
      store,
    },
    { hooks },
  );
  const spans = await at.system.call("ledger.query_trace", { trace_id: contract.run_id });
  const seen = spans.map(({ attributes }) => {
    const { hook_id, event, verdict } = attributes as Record<string, string>;
    return `${event} ${hook_id} ${verdict}`;
  });
  return { result, bodies, contract, seen, hooks };
}

describe("a run with hooks over the real kernel", () => {
  it(
    "goes from the session to its end, and every hook is in the record",
    async () => {
      await approveDefault(at, "protected-path");
      await approveScript(at, "shorter", { priority: 200, tool_pattern: "edit" }, SHORTER);
      for (const event of ["SessionStart", "UserPromptSubmit", "PostToolUse", "Stop"] as const) {
        await approveScript(at, `on-${event}`, { event, security: false }, WATCH);
      }
      writeFileSync(join(at.project, "note.md"), "παλιό");
      const { result, bodies, contract, seen, hooks } = await runTurns("Γράψε τη σημείωση.", [
        calls(call("e1", "edit"), args({ path: ".env", text: "x" })),
        calls(call("e2", "edit"), args({ path: "note.md", text: "ένα\nδύο\nτρία\nτέσσερα" })),
        says(text("Έτοιμο.")),
      ]);
      expect(result).toMatchObject({ refused: null, receipt: { terminal_state: "succeeded" } });
      expect(result.receipt.outstanding_effects).toEqual([]);
      expect(readFileSync(join(at.project, "note.md"), "utf8")).toBe("ένα\nδύο");
      expect(bodies[1]).toContain(".env is protected");
      expect(bodies[2]).toContain("a hook has changed the arguments of this call");
      expect(seen).toEqual([
        "SessionStart on-SessionStart allow",
        "UserPromptSubmit on-UserPromptSubmit allow",
        "PreToolUse protected-path deny",
        "PreToolUse protected-path allow",
        "PreToolUse shorter allow",
        "PostToolUse on-PostToolUse allow",
        "Stop on-Stop allow",
      ]);
      expect(hooks.log.executions(2).map(({ hook_id }) => hook_id)).toEqual([
        "protected-path",
        "shorter",
        "on-PostToolUse",
      ]);
      const { effects } = await at.system.call("run.review", { run_id: contract.run_id });
      expect(effects.every(({ state }) => state === "confirmed")).toBe(true);
    },
    SLOW,
  );

  it(
    "ends before the first request when a hook refuses the task",
    async () => {
      await approveScript(at, "on-UserPromptSubmit", { event: "UserPromptSubmit" }, WATCH);
      const { result, bodies, contract } = await runTurns("Ο κωδικός μου είναι 1234.", [
        says(text("Κανείς δεν το ζητά.")),
      ]);
      expect(bodies).toEqual([]);
      expect(result.refused).toBe("the hook on-UserPromptSubmit: UserPromptSubmit");
      const { run } = await at.system.call("run.review", { run_id: contract.run_id });
      expect(run).toMatchObject({ state: "cancelled", state_reason: "hook_denied" });
    },
    SLOW,
  );
});
