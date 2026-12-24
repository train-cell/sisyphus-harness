/** The skill that fits a task goes to the model with the goal: found by the real memory program, read from the real store (plan §7.2, H9). */
import { mkdirSync, writeFileSync } from "node:fs";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  args,
  call,
  calls,
  closeReplays,
  says,
  text,
} from "../../../runtime/test/support/replay.ts";
import type { UsedPart } from "../../src/parts/in-use.ts";
import { setupOfRun } from "../../src/work/story.ts";
import { Changes } from "../support/changes.ts";
import { Workshop } from "../support/workshop.ts";

let shop: Workshop;
let changes: Changes;
beforeAll(async () => {
  shop = await Workshop.open();
  changes = await Changes.in(shop);
  await shop.scene([says(text("Έτοιμο."))]);
  await turned("on");
});
beforeEach(() => shop.scene([says(text("Έτοιμο."))]));
afterEach(closeReplays);
afterAll(() => shop.close());

const turned = async (value: "on" | "off") => {
  const done = await shop.cli(["flags", "set", "skills.fitting", value]);
  expect(done.exit, done.err).toBe(0);
};

interface Seen {
  readonly session_id: string;
  readonly err: string;
  /** Each request with what stands in it. */
  readonly requests: readonly string[];
  readonly parts: readonly UsedPart[];
}

const LOOKS = calls(call("c1", "read"), args({ path: "a.txt" }));

async function run(goal: string, ...more: string[]): Promise<Seen> {
  const server = await shop.modelSays([LOOKS, says(text("Έτοιμο."))]);
  const done = await shop.cli(["run", goal, "-m", "ask", "--json", ...more]);
  expect(done.exit, done.err).toBe(0);
  const { run_id } = done.json() as { run_id: string };
  const { session_id } = await shop.at.system.call("run.get", { run_id });
  const requests = server.player.requests.map(({ request }) => JSON.stringify(request.messages));
  const parts = (await setupOfRun(shop.at.system, run_id))?.parts ?? [];
  return { session_id, err: done.err, requests, parts };
}

const times = (whole: string | undefined, part: string): number =>
  (whole ?? "").split(part).length - 1;
const FIX = "Run exactly the failing test, alone";

describe("a skill that comes with the harness", () => {
  it.each(["Ένα τεστ αποτυγχάνει, φτιάξε το", "The login test fails, repair it"])(
    "goes with the goal that it fits, once: %s",
    async (goal) => {
      const { requests, parts } = await run(goal);
      expect(requests.map((request) => times(request, FIX))).toEqual([1, 1]);
      expect(requests[0]).toContain('The skill \\"fix-failing-test\\" of this program fits');
      expect(parts).toEqual([{ id: "skill.fix-failing-test", sha256: null, arm: "live" }]);
    },
  );

  it("stays away when nothing fits, when the flag is off, and when the goal names a text of its own", async () => {
    expect((await run("Καλημέρα")).parts).toEqual([]);
    mkdirSync(shop.inProject(".claude/commands"), { recursive: true });
    const words = "Ένα τεστ αποτυγχάνει. Κοίτα πρώτα το αρχείο.";
    writeFileSync(shop.inProject(".claude/commands/fix.md"), words);
    const named = await run("/fix");
    expect([times(named.requests[0], words), times(named.requests[0], FIX)]).toEqual([1, 0]);
    await turned("off");
    const without = await run("Ένα τεστ αποτυγχάνει, φτιάξε το");
    await turned("on");
    expect([without.parts, times(without.requests[0], FIX)]).toEqual([[], 0]);
  });
});

it("a skill of the project has its place in the list already, and is not said twice", async () => {
  const folder = ".claude/skills/pack";
  mkdirSync(shop.inProject(folder), { recursive: true });
  const text = `---\nname: pack\ndescription: Packs a release.\nmetadata:\n  triggers-el: "πακέταρε την έκδοση"\n---\nΤρέξε πρώτα τα τεστ.\n`;
  writeFileSync(shop.inProject(`${folder}/SKILL.md`), text);
  const { requests, parts } = await run("Πακέταρε την έκδοση");
  expect(requests[0]).toContain("Packs a release.");
  expect(requests[0]).not.toContain("Τρέξε πρώτα τα τεστ.");
  expect(parts).toEqual([]);
});

describe("a skill of the store", () => {
  const skillOf = (body: string) => ({
    "SKILL.md": `---\nname: tides\ndescription: Reads the tide table.\nmetadata:\n  triggers-el: "παλίρροια"\n---\n${body}\n`,
  });

  it("is used from the next conversation on, and one that has begun keeps what it had", async () => {
    const first = await changes.taught("lesson-1", "skill.tides", skillOf("Πρώτη έκδοση."));
    const old = await run("Πότε έχει παλίρροια;");
    expect(old.requests[0]).toContain("Πρώτη έκδοση.");
    expect(old.parts).toEqual([{ id: "skill.tides", sha256: first, arm: "live" }]);

    const second = await changes.taught("lesson-2", "skill.tides", skillOf("Δεύτερη έκδοση."));
    const goesOn = await run("Και αύριο, παλίρροια;", "--session", old.session_id);
    expect(goesOn.parts).toEqual([{ id: "skill.tides", sha256: first, arm: "kept" }]);
    expect(goesOn.requests[0]).not.toContain("Δεύτερη έκδοση.");
    const next = await run("Πότε έχει παλίρροια;");
    expect(next.parts).toEqual([{ id: "skill.tides", sha256: second, arm: "live" }]);
    expect(next.requests[0]).toContain("Δεύτερη έκδοση.");
  });
});
