/**
 * A part that has checks of its own (plan §8.6). Parts that a person types have none, so no command leads here today. This test goes one step
 * below the command: real hands below a real run, with a real kernel, sandbox, git and checks. Nothing of ours is replaced.
 */
import { readOwn } from "@harness/importers";
import { type Ended, type Errand, MixedHands } from "@harness/orchestrator";
import { KernelRunStore, type NewEvent } from "@harness/runtime";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { closeReplays, says, text } from "../../runtime/test/support/replay.ts";
import { lookOf } from "../src/show/look.ts";
import { ExternalHands } from "../src/team/external-hands.ts";
import { HelperGuard } from "../src/team/guard.ts";
import { KernelHands } from "../src/team/hands.ts";
import { Rooms } from "../src/team/room-for.ts";
import { RunApprover } from "../src/work/approver.ts";
import { newRunId } from "../src/work/begin.ts";
import { checksFor } from "../src/work/checks.ts";
import { contractOf } from "../src/work/contract.ts";
import { storedFlags } from "../src/work/flags.ts";
import { projectAt } from "../src/work/project.ts";
import { type Outside, outsideSince } from "./support/record.ts";
import { allow, willDo, withOutsiders } from "./support/stand-ins.ts";
import { runsIn } from "./support/team.ts";
import type { Workshop } from "./support/workshop.ts";

let shop: Workshop;
beforeAll(async () => {
  ({ shop } = await withOutsiders());
});
afterAll(async () => {
  await closeReplays();
  await shop.close();
});

const WORKER = "replay/replay-model";

/** One part with these checks, given to the program below a run that leads. The person allows it with `approve`. */
async function give(does: string, done: string[]): Promise<{ ended: Ended; outside: Outside }> {
  await shop.scene([says(text("Nobody should have asked me."))]);
  willDo(shop, does, { "one/a.txt": "πριν\n" });
  const folder = `${shop.root}-αντίγραφο`;
  shop.git("worktree", "add", "--quiet", "-b", "copy", folder);
  const { system, owner, home: appHome } = shop.at;
  const project = await projectAt(folder, shop.env);
  const { project_id } = project.ref;
  const { session_id } = await system.call("ledger.session_create", {
    ...{ surface: "tui", mode: "accept_edits", model_profile: WORKER, project_id },
  });
  const contract = contractOf({
    ...{ runId: newRunId(), sessionId: session_id, project, goal: "Όλη η δουλειά" },
    ...{ mode: "accept_edits", checks: checksFor("accept_edits", [], null), caps: {} },
    privacy: { local_only: false, allowed_providers: ["replay", "external-claude"] },
  });
  const before = (await runsIn(shop)).length;
  const grant = await system.call("run.submit", { contract });
  const store = await KernelRunStore.connect({ appHome, grant });
  await store.open();
  const tell = (event: NewEvent) => store.append(event);
  const { stdout, stderr, stdin } = process;
  const look = lookOf(
    {
      stdout,
      stderr,
      stdin,
      env: shop.env,
      cwd: folder,
      interrupted: new AbortController().signal,
    },
    true,
  );
  const note = () => undefined; // empty: the record says it all
  const asking = { owner: async () => owner, sitting: null, look, patienceMs: 120_000 };
  const { run } = grant;
  const guard = await HelperGuard.open({
    ...{ appHome, run, flags: await storedFlags(system), folders: [], onProblem: note },
    ...{ modelId: "replay-model", providerId: "replay" },
    approver: new RunApprover({ ...asking, system, run, note, tell }),
  });
  const common = { env: shop.env, system, lead: run, until: null, guard, tell };
  const own = new KernelHands({
    around: { appHome, own: await readOwn(appHome), hookFolders: [], asking, note },
    ...{ ...common, worker: WORKER, planner: WORKER, rooms: new Rooms(system), talk: null },
  });
  const outside = new ExternalHands({
    ...{ ...common, around: { appHome, asking, note }, modelId: "replay-model", own },
  });
  const errand: Errand = {
    ...{ run_id: newRunId(), role: "worker", title: "part-1: άλλαξε το a", goal: "Άλλαξε το a" },
    ...{ scope: ["one"], done, folder, session_id: null, tools: [], by: "claude" },
  };
  // stands in: the crew, which only writes down who has begun. `external-team.test.ts` has the real one.
  const listening = { began: async () => undefined, answered: () => undefined };
  try {
    const working = new MixedHands(own, outside).work(
      errand,
      listening,
      new AbortController().signal,
    );
    expect((await allow(shop, await shop.questionCode())).exit).toBe(0);
    const ended = await working;
    const [first] = await outsideSince(shop, before + 1);
    if (first === undefined) throw new Error("it has no run");
    return { ended, outside: first };
  } finally {
    guard.close();
    await store.close();
  }
}

describe("a part with a check of its own", () => {
  it("does not succeed by its word or its exit code when the check says no", async () => {
    const { ended, outside } = await give('echo μετά > one/a.txt; says="Όλα τα τεστ περνούν!"', [
      "grep -q καλό one/a.txt",
    ]);
    expect(ended.outcome).toBe("failed");
    expect(outside.evidence).toMatchObject({ code: 0, files: ["one/a.txt"] });
    expect(outside.run.receipt).toMatchObject({
      ...{ terminal_state: "failed", state_reason: "check_failed" },
      checks: [{ check_id: "named-1", outcome: "failed" }],
    });
  });

  it("does not fail by its exit code either, when the check passes", async () => {
    const { ended, outside } = await give("echo καλό > one/a.txt; code=3", [
      "grep -q καλό one/a.txt",
    ]);
    expect(ended.outcome).toBe("done");
    expect(outside.evidence).toMatchObject({ code: 3 });
    expect(outside.run.receipt?.terminal_state).toBe("succeeded");
  });

  it("is not taken when it has changed the script of that check", async () => {
    const { ended, outside } = await give("echo 'exit 0' > one/own.sh", ["sh one/own.sh"]);
    expect(ended).toMatchObject({ outcome: "failed", why: expect.stringContaining("one/own.sh") });
    expect(outside.run.receipt?.state_reason).toBe("external_changed_checks");
  });
});
