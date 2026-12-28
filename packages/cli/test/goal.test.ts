/** A goal that stands beside every task of a conversation (plan §7.6), with the real program and kernel. Only the model is played. */
import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { closeReplays, says, text } from "../../runtime/test/support/replay.ts";
import { lineIn } from "../src/work/aim.ts";
import { Workshop } from "./support/workshop.ts";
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
