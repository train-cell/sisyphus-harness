/** A goal that stands beside every task of a conversation (plan §7.6), with the real program and kernel. Only the model is played. */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { closeReplays, says, text } from "../../runtime/test/support/replay.ts";
import { lineIn } from "../src/work/aim.ts";
import { partOf, switchOff, switchOn } from "./support/team.ts";
import { many, twoModels } from "./support/two-models.ts";
import { Workshop, writes } from "./support/workshop.ts";
import { Opened } from "./tui/support/desk.ts";

const AIM = "Όλα τα τεστ πράσινα πριν την Παρασκευή";
let shop: Workshop;
const open: Opened[] = [];
beforeAll(async () => {
  shop = await Workshop.open();
});
afterEach(async () => {
  for (const { desk, kernel } of open.splice(0)) {
    await desk.close(5_000);
    await kernel.close();
  }
  await closeReplays();
});
afterAll(() => shop.close());

/** Whatever the width has broken into lines is one line again. */
const inOne = (all = "") => all.replace(/\s+/g, " ");
const turn = (words: string) => says(text(words));
const place = (session: string) => join(shop.at.home, "config", "goals", `${session}.json`);
/** The front of each request that the model got, as one text. */
const frontsOf = (replay: Awaited<ReturnType<Workshop["scene"]>>): string[] =>
  replay.player.requests.map(({ request }) => {
    const front = request.messages.find(({ role }) => role === "system")?.text ?? "";
    expect(front).not.toBe("");
    return front;
  });
async function begun(...words: string[]) {
  const ran = await shop.cli(["run", ...words, "--json"]);
  expect(ran.exit, ran.err).toBe(0);
  const { run_id } = ran.json() as { run_id: string };
  const run = await shop.at.system.call("run.get", { run_id });
  return { run, session: run.session_id };
}

describe("the goal of a conversation", () => {
  it("goes along with every task of it, and with none after the person has ended it", async () => {
    const replay = await shop.scene([
      turn("Διόρθωσα δύο.\n\n**Goal:** δύο από τα πέντε τεστ, λείπουν τρία"),
      turn("Και άλλο ένα.\nGoal: τρία από τα πέντε"),
      turn("Έτοιμο."),
    ]);
    const { run, session } = await begun("Διόρθωσε τα τεστ", "--goal", AIM);
    // The words of the task stay what the person has typed.
    expect(run.contract.goal).toBe("Διόρθωσε τα τεστ");
    await begun("Και το επόμενο", "--session", session);
    const shown = await shop.cli(["goal", "--session", session]);
    expect(inOne(shown.out)).toContain(AIM);
    expect(inOne(shown.out)).toContain("τρία από τα πέντε");
    const ended = await shop.cli(["goal", "--done", "--session", session, "--json"]);
    expect(ended.json()).toMatchObject({ did: "done", goal: null, said: "τρία από τα πέντε" });
    expect(existsSync(place(session))).toBe(false);
    await begun("Τι ώρα είναι;", "--session", session);
    const fronts = frontsOf(replay);
    expect(fronts.map((front) => front.includes(AIM))).toEqual([true, true, false]);
  });

  it("changes nothing of a request without one, and nothing of the rights and limits of a run", async () => {
    const [one, two, three] = [turn("Ένα."), turn("Δύο."), turn("Τρία.")];
    const replay = await shop.scene([one, two, three]);
    const plain = await begun("Πες ένα");
    const other = await begun("Πες δύο", "--goal", AIM);
    const last = await begun("Πες τρία");
    const [first = "", , third = ""] = frontsOf(replay);
    expect(third).toBe(first);
    const without = ({ run }: typeof plain) => {
      const {
        run_id: _run,
        session_id: _session,
        goal: _goal,
        deadline_utc: _end,
        ...rest
      } = run.contract;
      return rest;
    };
    expect(without(other)).toEqual(without(plain));
    expect(without(last)).toEqual(without(plain));
  });

  it("is said anew or let go from outside, and a wrong wish is refused", async () => {
    await shop.scene([turn("Ένα.")]);
    const { session } = await begun("Πες ένα");
    const none = await shop.cli(["goal", "--session", session]);
    expect(none.out).toContain("has no goal");
    expect((await shop.cli(["goal", "--done", "--session", session])).exit).toBe(2);
    const set = await shop.cli(["goal", AIM, "--session", session]);
    expect([set.exit, inOne(set.out).includes(AIM), existsSync(place(session))]).toEqual([
      0,
      true,
      true,
    ]);
    for (const wrong of [["--done", "--drop"], [AIM, "--drop"], ["x".repeat(1_001)]])
      expect((await shop.cli(["goal", ...wrong, "--session", session])).exit).toBe(2);
    expect(inOne((await shop.cli(["goal", "--session", session])).out)).toContain(AIM);
    const greek = { env: { ...shop.env, LANG: "el_GR.UTF-8" }, columns: 40 };
    const shown = (await shop.cli(["goal", "--session", session], greek)).out;
    expect(inOne(shown)).toContain(`Στόχος: ${AIM}`);
    for (const line of shown.split("\n")) expect([...line].length).toBeLessThanOrEqual(40);
    expect((await shop.cli(["goal", "--drop", "--session", session])).exit).toBe(0);
    expect(existsSync(place(session))).toBe(false);
  });

  it("is missed with a word when its file is broken, and never without one", async () => {
    const replay = await shop.scene([turn("Ένα."), turn("Δύο.")]);
    const { session } = await begun("Πες ένα", "--goal", AIM);
    writeFileSync(place(session), "{ broken");
    const ran = await shop.cli(["run", "Πες δύο", "--session", session]);
    expect(ran.exit).toBe(2);
    expect(ran.err).toContain("/goal --drop");
    expect(replay.player.requests).toHaveLength(1);
    // Nothing has begun, so the conversation has no second run that failed.
    const { runs } = await shop.at.system.call("run.list", { session_id: session, limit: 9 });
    expect(runs).toHaveLength(1);
    expect((await shop.cli(["goal", "--drop", "--session", session])).exit).toBe(0);
  });
});

describe("the goal of a conversation that several agents work on", () => {
  /** With this the model is asked for its line about how far the goal is. */
  const ASKS = "End the last answer";
  afterEach(() => switchOff(shop, "planned", "parallel"));

  it("reaches whoever plans, works and reviews, and only the one who answers the person says how far it is", async () => {
    await shop.scene([turn("Ναι.")]);
    await switchOn(shop, "planned");
    const good = turn('Κοίταξα.\n{"verdict": "good", "findings": []}');
    const { small, large } = await twoModels(
      shop,
      [turn("Δεν άλλαξα τίποτα.\nGoal: μηδέν από τα πέντε")],
      [turn("Μην αλλάξεις τίποτα."), good],
    );
    const { session } = await begun("Διόρθωσε τα τεστ", "--goal", AIM, "--plan-first");
    const [planner = "", reviewer = ""] = frontsOf(large);
    const [worker = ""] = frontsOf(small);
    expect([planner, worker, reviewer].map((front) => front.includes(AIM))).toEqual(many(true, 3));
    expect([planner, worker, reviewer].map((front) => front.includes(ASKS))).toEqual([
      ...[false, true, false],
    ]);
    expect(inOne((await shop.cli(["goal", "--session", session])).out)).toContain(
      "μηδέν από τα πέντε",
    );
  });

  it("reaches each agent of a task in parts, and none of a conversation without one", async () => {
    await shop.scene([turn("Ναι.")]);
    await switchOn(shop, "parallel");
    const parts = ["--part", "α: γράψε το ένα.txt", "--part", "b: write two.txt"];
    const scene = [
      partOf("part-1", writes("α/ένα.txt", "πρώτο\n")),
      partOf("part-2", writes("b/two.txt", "second\n")),
      partOf("part-1", turn("Έτοιμο.")),
      partOf("part-2", turn("Done.")),
    ];
    const words = ["Φτιάξε δύο αρχεία", "--mode", "accept-edits", ...parts];
    const replay = await shop.scene(scene);
    await begun(...words, "--goal", AIM);
    const fronts = frontsOf(replay);
    expect(fronts.map((front) => [front.includes(AIM), front.includes(ASKS)])).toEqual(
      many([true, false], 4),
    );
    const plain = await shop.scene(scene);
    await begun(...words);
    expect(frontsOf(plain).map((front) => front.includes(AIM))).toEqual(many(false, 4));
  });
});

describe("the goal of a conversation that was copied", () => {
  it("goes along as it stands at that moment, and from then on each of the two has its own", async () => {
    const replay = await shop.scene([turn("Ένα."), turn("Δύο."), turn("Τρία.")]);
    const { run, session } = await begun("Πες ένα", "--goal", AIM);
    const forked = await shop.cli(["fork", run.run_id, "--json"]);
    expect(forked.exit, forked.err).toBe(0);
    const copy = (forked.json() as { session_id: string }).session_id;
    expect(readFileSync(place(copy), "utf8")).toBe(readFileSync(place(session), "utf8"));
    expect((await shop.cli(["goal", "--done", "--session", copy])).exit).toBe(0);
    await begun("Πες δύο", "--session", session);
    const last = await begun("Πες τρία", "--session", copy);
    expect(frontsOf(replay).map((front) => front.includes(AIM))).toEqual([true, true, false]);

    // A conversation without a goal has a copy without one.
    const bare = await shop.cli(["fork", last.run.run_id, "--json"]);
    expect(bare.exit, bare.err).toBe(0);
    expect(existsSync(place((bare.json() as { session_id: string }).session_id))).toBe(false);
  });

  it("stands beside the same words when they are sent once more, also those of the first task", async () => {
    const replay = await shop.scene(many(turn("Ορίστε."), 4));
    const one = new Opened(shop);
    open.push(one);
    await one.desk.open();
    await one.desk.submit(`/goal ${AIM}`);
    await one.desk.submit("Πες ένα");
    await one.desk.submit("/retry");
    const second = one.desk.sessionId;
    await one.desk.submit("Πες δύο");
    await one.desk.submit("/retry");
    expect(one.desk.sessionId).not.toBe(second);
    expect(frontsOf(replay).map((front) => front.includes(AIM))).toEqual(many(true, 4));
  });
});

describe("/goal on the screen", () => {
  it("waits for the first task, stands beside it, and is shown with what the model has said", async () => {
    const replay = await shop.scene([
      turn("Διόρθωσα ένα.\nGoal: ένα από τα πέντε"),
      turn("Τέλος."),
    ]);
    const at = new Opened(shop);
    open.push(at);
    await at.desk.open();
    await at.desk.submit(`/goal ${AIM}`);
    expect(inOne(at.of("page").at(-1)?.text)).toContain(AIM);
    await at.desk.submit("Διόρθωσε");
    await at.desk.submit("/goal");
    const page = inOne(at.of("page").at(-1)?.text);
    expect(page).toContain(AIM);
    expect(page).toContain("ένα από τα πέντε");
    await at.desk.submit("/goal --done");
    await at.desk.submit("Και τώρα;");
    expect(frontsOf(replay).map((front) => front.includes(AIM))).toEqual([true, false]);
  });
});

describe("the line of the model", () => {
  it("is the last one with the mark, without its signs, and nothing when there is none", () => {
    expect(lineIn("a\n**Goal:** half\nGoal: whole\nbye")).toBe("whole");
    expect(lineIn("> **Goal**: half")).toBe("half");
    expect([lineIn("The Goal: no"), lineIn("Goal:"), lineIn("")]).toEqual([null, null, null]);
  });
});
