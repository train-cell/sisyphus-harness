/**
 * `run --all-off` (plan §4 rule 6, §11.1): the baseline of every measurement is the program with each switch at its off value and without
 * anything that it has learned, whatever is stored. Everything here is the real program with the real kernel and store.
 * stands in: the replay server, for a real model, which would cost money; and the word of the gate (`support/changes.ts` says why).
 */
import { CAREFUL } from "@harness/router";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { args, call, calls, closeReplays, says, text } from "../../runtime/test/support/replay.ts";
import { KNOWN_FLAGS, storeFlag } from "../src/work/flags.ts";
import { setupOfRun } from "../src/work/story.ts";
import { Changes, learnedOf, MODEL, SWITCHES, switchesOf } from "./support/changes.ts";
import { cutOff } from "./support/cut-off.ts";
import { hookAt } from "./support/guards.ts";
import { heardOf } from "./support/heard.ts";
import { runsIn } from "./support/team.ts";
import { bash, Workshop, writes } from "./support/workshop.ts";

let shop: Workshop;
let changes: Changes;
beforeAll(async () => {
  shop = await Workshop.open({ keepsSecrets: true });
  changes = await Changes.in(shop);
  await shop.scene([says(text("Έτοιμο."))]);
});
afterEach(closeReplays);
afterAll(() => shop.close());

const GOAL = "Τι κάνει το έργο;";
const LESSON = "Τρέξε τα τεστ με pnpm και όχι με npm";

/** One task that reads a file, and everything that the model got for it. */
async function run(...more: string[]) {
  const looks = calls(call("c1", "read"), args({ path: "a.txt" }));
  const server = await shop.modelSays([looks, says(text("Έτοιμο."))]);
  const done = await shop.cli(["run", GOAL, "--json", ...more]);
  expect(done.exit, done.err).toBe(0);
  const { run_id } = done.json() as { run_id: string };
  return {
    ...{ run_id, err: done.err },
    setup: await setupOfRun(shop.at.system, run_id),
    used: await heardOf(shop.at.system, run_id),
    asked: server.player.requests.map(({ request }) => request),
  };
}

/** Every switch on for every model, as the owner stores it. */
async function switchAllOn(): Promise<void> {
  const { items } = await shop.at.system.call("flags.list", {});
  for (const flag of KNOWN_FLAGS) {
    const value =
      flag.off.kind === "number"
        ? ({ kind: "number", value: 2 } as const)
        : ({ kind: "switch", value: true } as const);
    const before = items.find(({ flag_id }) => flag_id === flag.flag_id);
    await storeFlag(shop.at.owner, flag, value, "*", before);
  }
}

/** Settings for exactly this model that were measured, and that the gate has accepted. */
async function acceptedProfile(run_id: string): Promise<void> {
  const { system } = shop.at;
  const { events } = await system.call("run.events", { run_id, limit: 1 });
  const { model_version } = (events[0]?.payload ?? {}) as { model_version: string };
  const settings = {
    ...CAREFUL,
    output_limits: { ...CAREFUL.output_limits, max_output_tokens: 77 },
  };
  const profile = { profile_id: "measured", model_id: MODEL, model_version, settings };
  const files = { "profile.json": JSON.stringify(profile) };
  await changes.propose("cand-profile", "profile.measured", files);
  await changes.decide("cand-profile", "accept");
  await system.call("profiles.stage", profile);
  await system.call("profiles.verify", { profile_id: "measured", candidate_id: "cand-profile" });
}

describe("a home in which every switch is on and something was learned", () => {
  let first: Awaited<ReturnType<typeof run>>;
  beforeAll(async () => {
    first = await run();
    const { contract } = await shop.at.system.call("run.get", { run_id: first.run_id });
    const lines = learnedOf(contract.project.project_id, LESSON);
    await changes.taught("lesson-pnpm", "rule.learned-pnpm", lines);
    await changes.tried("cand-switches", SWITCHES, switchesOf({ "tools.deferral": true }));
    await acceptedProfile(first.run_id);
    await hookAt(
      shop,
      { id: "no-reading", event: "PreToolUse" },
      '() => ({ action: "deny", reason: "όχι" })',
    );
  });

  it("asks the model for exactly what it asked for on the first day", async () => {
    // The profile works for whoever does not say it. It belongs to the model at this address, so that is asked here and not further down.
    expect((await run()).setup?.profile).toMatchObject({ id: "measured", status: "verified" });
    await switchAllOn();
    const done = await run("--all-off");
    expect(done.asked).toEqual(first.asked);
    expect(done.used).toEqual({ flags: [], parts: [], offered: [] });
    expect(done.setup).toEqual({ ...first.setup, all_off: true });
    // The hooks of the person are behind a switch too, so they have to read that.
    expect(done.err).toMatch(/every switch is off.*hooks/su);

    const why = await shop.cli(["explain", done.run_id]);
    expect(why.out.replaceAll(/\s+/gu, " ")).toContain("every switch was off (--all-off)");
  });

  it("and without the option it does not", async () => {
    for (const { flag_id } of KNOWN_FLAGS)
      if (!["tools.deferral", "hooks.enabled"].includes(flag_id))
        await shop.cli(["flags", "set", flag_id, "off"]);
    const done = await run();
    expect(done.setup).not.toHaveProperty("all_off");
    expect(JSON.stringify(done.asked)).toContain(LESSON);
    expect(done.used?.flags.map(({ flag_id }) => flag_id)).toEqual([
      "hooks.enabled",
      "tools.deferral",
    ]);
    expect(done.setup?.parts?.map(({ id }) => id)).toEqual([SWITCHES, "rule.learned-pnpm"]);
  });

  it("holds for whoever looks at the work after it", async () => {
    await shop.modelSays([
      writes("β.txt", "δύο\n"),
      says(text("Έγραψα το β.txt.")),
      says(text(`Το διάβασα.\n${JSON.stringify({ verdict: "good", findings: [] })}`)),
    ]);
    const words = ["-m", "accept-edits", "--prefer", "thorough", "--all-off", "--json"];
    const done = await shop.cli(["run", "Γράψε το β.txt", ...words]);
    expect(done.exit, done.err).toBe(0);
    const [task, look] = (await runsIn(shop)).slice(-2);
    expect(look?.parent_run_id).toBe(task?.run_id);
    for (const one of [task, look])
      expect(await setupOfRun(shop.at.system, one?.run_id ?? "")).toMatchObject({
        ...{ all_off: true, parts: [], on_the_shelf: [] },
      });
  });

  it("stays so when another program goes on with the run", async () => {
    // A command that nobody knows asks first, and the program is killed while it waits.
    await shop.modelSays([bash("touch γ.txt"), says(text("Έτοιμο."))]);
    const run_id = await cutOff(shop, "Φτιάξε το γ.txt", undefined, ["--all-off"]);
    const server = await shop.modelSays([says(text("Έτοιμο."))]);
    const done = await shop.cli(["resume", run_id, "--json"]);
    expect(JSON.stringify(server.player.requests), done.err).not.toContain(LESSON);
    const { events } = await shop.at.system.call("run.events", {
      run_id,
      after_seq: 0,
      limit: 500,
    });
    const setups = events.filter(
      ({ payload }) => (payload as { phase?: string }).phase === "setup",
    );
    expect(setups).toHaveLength(2);
    for (const { payload } of setups) expect(payload).toMatchObject({ all_off: true, parts: [] });
  }, 60_000);
});

describe("what does not go together with it", () => {
  it.each([
    [["--parts", "."], "--parts"],
    [["--plan-first"], "--plan-first"],
    [["--part", "a.txt: άλλαξέ το"], "--part"],
  ])("%j is refused before anything begins", async (words, named) => {
    const before = await runsIn(shop);
    const done = await shop.cli(["run", GOAL, "--all-off", ...words]);
    expect(done.exit).toBe(2);
    expect(done.err).toContain("--all-off");
    expect(done.err).toContain(named);
    expect(await runsIn(shop)).toEqual(before);
  });
});
