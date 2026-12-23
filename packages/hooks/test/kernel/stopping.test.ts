/** Hooks that run at the same time and hooks that are stopped, with the real kernel (plan H5: "kill process group after grace"). */
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { readApprovals, withdrawHook } from "../../src/approvals.ts";
import type { HookInput } from "../../src/rights.ts";
import { never } from "../support/world.ts";
import {
  about,
  approveScript,
  approveStandIn,
  closeHooks,
  endScene,
  hooksFor,
  mark,
  processesOf,
  runOf,
  type Scene,
  scene,
} from "./support.ts";

let at: Scene;
beforeAll(async () => {
  at = await scene();
}, 60_000);
afterEach(async () => {
  closeHooks();
  for (const id of (await readApprovals(at.home)).keys()) await withdrawHook(at.home, id);
}, 60_000);
afterAll(() => endScene(at), 60_000);

const SLOW = 120_000;
/** Answers after the time that its input names. Its input stands in the list of processes, and so a test sees it live. */
const WAITS = `import { readFileSync } from "node:fs";
const { arguments: values } = JSON.parse(readFileSync(0, "utf8"));
await new Promise((done) => setTimeout(done, values.ms));
process.stdout.write('{"action":"allow","reason":"ναι"}');`;

/** Waits until as many processes have the mark, and fails when they never come. */
async function alive(name: string, count = 1): Promise<void> {
  const until = Date.now() + 60_000;
  while (processesOf(name).length < count) {
    if (Date.now() > until) throw new Error(`${count} processes with ${name} never lived together`);
    await new Promise((done) => setTimeout(done, 50));
  }
}

const values = (some: Record<string, unknown>) => ({ arguments: some as HookInput["arguments"] });

describe("a hook that is stopped", () => {
  it(
    "ends with the run and with all of its children, and the hooks of the end still run",
    async () => {
      const name = mark();
      await approveStandIn(at, "stubborn", name, { timeout_ms: 60_000 });
      const last = { event: "Stop", security: false } as const;
      const yes = `process.stdout.write('{"action":"log","reason":"x"}');`;
      await approveScript(at, "last", last, yes);
      const { grant } = await runOf(at);
      const { hooks } = await hooksFor(at, grant.run);
      const stop = new AbortController();
      const act = (what: string) => about(grant.run, values({ act: what }));
      const answer = hooks.dispatch(act("stubborn"), stop.signal);
      await alive(name, 4);
      stop.abort();
      // The hooks of the end come right after a cancel. They are not stopped together with the ones before.
      const bye = hooks.dispatch(about(grant.run, { event: "Stop", arguments: {} }), never, 9);
      // It ignores the signal of the kernel for its 5 seconds, and nobody waits so long for its answer.
      expect(await answer).toMatchObject({
        verdict: "deny",
        reason: "the hook stubborn: it was told to stop and did not end in time",
      });
      expect(hooks.log.executions(0)).toMatchObject([{ status: "crash" }]);
      await hooks.settled(60_000);
      expect(processesOf(name)).toEqual([]);
      await bye;
      expect(hooks.log.executions(9)).toMatchObject([{ hook_id: "last", status: "ok" }]);
      const next = hooks.dispatch(act("leave"), stop.signal);
      await expect(next).rejects.toMatchObject({ code: "ERR_HOOK_STOPPED" });
    },
    SLOW,
  );
});

describe("hooks of calls that run side by side", () => {
  it(
    "live at the same time",
    async () => {
      await approveScript(at, "waits", { timeout_ms: 60_000 }, WAITS);
      const { grant } = await runOf(at);
      const { hooks } = await hooksFor(at, grant.run);
      const stop = new AbortController();
      const names = [mark(), mark(), mark()];
      const all = names.map((name) =>
        hooks.dispatch(about(grant.run, values({ ms: 55_000, name })), stop.signal),
      );
      // Each of them lives until it is stopped, so the last one comes only when nobody waits for the first.
      for (const name of names) await alive(name);
      expect(names.filter((name) => processesOf(name).length > 0)).toEqual(names);
      stop.abort();
      for (const { verdict } of await Promise.all(all)) expect(verdict).toBe("deny");
      await hooks.settled(60_000);
      expect(names.flatMap(processesOf)).toEqual([]);
    },
    SLOW,
  );
});
