/** `history --changes` and `evolve …`: what the harness changes in itself, seen and decided by the person (plan §7.4, §10.1, H12, Appendix J4). */

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { closeReplays, says, text } from "../../../runtime/test/support/replay.ts";
import { Changes, RULE, ruleOf, SETTING, settingOf } from "../support/changes.ts";
import type { Around, Reply } from "../support/terminal.ts";
import { Workshop } from "../support/workshop.ts";
import { Opened } from "../tui/support/desk.ts";

let shop: Workshop;
let changes: Changes;
beforeAll(async () => {
  shop = await Workshop.open({ keepsSecrets: true });
});
beforeEach(() => shop.scene([says(text("Έτοιμο."))]));
afterEach(closeReplays);
afterAll(() => shop.close());

const inGreek = (around: Around = {}): Around => ({
  ...around,
  env: { ...shop.env, LANG: "el_GR.UTF-8" },
});
const answers = (...replies: Reply[]): Around => ({ isTerminal: true, replies });
const statusOf = async (id: string) => (await changes.story(id)).status;

describe("before anything has changed", () => {
  it("everything is off, and the history says that there is nothing", async () => {
    const seen = await shop.cli(["evolve"]);
    expect(seen.exit, seen.err).toBe(0);
    expect(seen.out).toBe(
      [
        "The harness looks for what goes wrong in its work  off",
        "It changes parts that are there, after your yes    off",
        "It adds new parts, after your yes                  off",
        "plugins review marks what nobody uses              off",
        "Harmless changes come into use without your yes    off",
        "",
        "No model is stopped.",
        "",
        "No change is on its way.",
        "",
      ].join("\n"),
    );
    const none = await shop.cli(["history", "--changes"], inGreek());
    expect([none.exit, none.out]).toEqual([0, "Το πρόγραμμα δεν άλλαξε τίποτα στον εαυτό του.\n"]);
  });

  it("the switches go on and off, and no change can come without a yes while Ring 0 is not sealed", async () => {
    expect((await shop.cli(["evolve", "on"], inGreek())).out).toMatch(
      /ψάχνει τι πάει στραβά στη δουλειά του +ναι\n.* ναι\n.* ναι\n.* ναι\n/,
    );
    // It is one switch for the person, and each of the ones below it is on.
    const before = (await shop.cli(["flags", "--json"])).json() as {
      flags: { flag_id: string; value: unknown }[];
    };
    const engine = before.flags.filter(({ flag_id }) => flag_id.startsWith("evolve."));
    expect(engine.map(({ flag_id, value }) => [flag_id, value])).toEqual([
      ["evolve.homeostasis", true],
      ["evolve.observe", true],
      ["evolve.propose", true],
      // It reads the network, so nobody gets it without its name.
      ["evolve.radar", false],
    ]);
    await shop.cli(["flags", "set", "evolve.radar", "on"]);
    // A feature that is off alone is told.
    await shop.cli(["flags", "set", "evolve.propose", "off"]);
    expect((await shop.cli(["evolve"])).out).toMatch(
      /its work +on\n.*yes +off\n.*yes +off\n.*uses +on\n/,
    );
    const off = await shop.cli(["evolve", "off", "--json"]);
    expect(off.json()).toMatchObject({
      features: { observe: false, propose: false, homeostasis: false },
      switches: { evolution_enabled: false, growth_enabled: false },
    });
    const after = (await shop.cli(["flags", "--json"])).json() as typeof before;
    expect(after.flags.find(({ flag_id }) => flag_id === "evolve.radar")?.value).toBe(false);
    const auto = await shop.cli(["evolve", "auto", "on"]);
    expect([auto.exit, auto.err]).toEqual([4, expect.stringContaining("Ring 0 is not sealed")]);
    expect((await shop.cli(["evolve", "auto", "off"])).out).toMatch(/without your yes +off\n/);
    for (const words of [["auto"], ["auto", "maybe"], ["release", "somebody"], ["release"]])
      expect((await shop.cli(["evolve", ...words])).exit).toBe(2);
    const free = await shop.cli(["evolve", "release", "all"]);
    expect(free.exit, free.err).toBe(0);
    expect(free.out).toContain("was not stopped: every model\n\nThe harness looks for");
  });
});

describe("a change that the gate has tested", () => {
  it("is shown whole, and waits until the person has said yes to what was shown", async () => {
    changes = await Changes.in(shop);
    const run = await shop.cli(["run", "Τι κάνει το έργο;", "-m", "ask", "--json"]);
    const { run_id } = run.json() as { run_id: string };
    const { contract } = await shop.at.system.call("run.get", { run_id });
    const { project_id } = contract.project;
    await changes.propose("cand-one", SETTING, settingOf(0.6, 900));
    const early = await shop.cli(["evolve", "approve", "cand-one", "--yes"]);
    expect([early.exit, early.err]).toEqual([
      2,
      expect.stringContaining('it is "waits, and nobody can try it"'),
    ]);
    const notYet = await shop.cli(["evolve", "show", "cand-one"], inGreek());
    expect(notYet.out).toContain("Ο έλεγχος δεν έχει τελειώσει.");
    await changes.decide("cand-one", "accept");
    await changes.step("promotion.start_shadow", "cand-one", project_id);
    expect(await statusOf("cand-one")).toBe("awaiting_approval");

    const seen = await shop.cli(["evolve"]);
    expect(seen.out).toContain("What the harness changed in itself · 1 waits for you");
    const alone = await shop.cli(["evolve", "approve", "last"]);
    expect(alone.exit).toBe(3);
    expect(await statusOf("cand-one")).toBe("awaiting_approval");
    const yes = await shop.cli(
      ["evolve", "approve", "last"],
      inGreek(answers(["Να μπει σε χρήση;", "ν"])),
    );
    expect(yes.exit, yes.err).toBe(0);
    for (const words of [
      "Κρατά και τον κλάδο",
      "Χάνει τον κλάδο μετά τη σύμπτυξη",
      "διορθώνει 1 παράδειγμα",
      "123.000 tokens",
      "compaction.json",
      '+   "procedural_allowance_tokens": 900',
      " τίποτα άλλο δεν χειροτέρεψε",
      "evolve reject cand-one",
    ])
      expect(yes.err).toContain(words);
    expect(yes.out).toContain("✓ εγκρίθηκε: Κρατά και τον κλάδο");
    expect(yes.out).toContain("Πρώτα παρακολουθείται");
    expect(await statusOf("cand-one")).toBe("approved");
    const twice = await shop.cli(["evolve", "approve", "cand-one", "--yes"]);
    expect(twice.exit).toBe(2);
  });

  it("goes when the person does not want it, with the reason in the record", async () => {
    await changes.reject("cand-one");
    await changes.propose("cand-two", RULE, ruleOf("Γράφε μεγάλα κείμενα"));
    await changes.decide("cand-two", "accept");
    await changes.step("promotion.start_shadow", "cand-two");
    const no = await shop.cli(["evolve", "reject", "cand-two", "--yes", "--reason", "δεν βοηθά"]);
    expect(no.exit, no.err).toBe(0);
    expect(await changes.story("cand-two")).toMatchObject({
      status: "rejected",
      reason: "δεν βοηθά",
    });
    const shown = await shop.cli(["evolve", "show", "cand-two"]);
    expect(shown.out).toContain("✗ not taken");
    expect(shown.out).toContain("δεν βοηθά");
    expect(shown.out).not.toContain("undo cand-two");
  });

  it("goes also before anybody has tried it, and a yes cannot come so early", async () => {
    await changes.propose("cand-early", RULE, ruleOf("Γράφε μόνο ποιήματα"));
    const yes = await shop.cli(["evolve", "approve", "cand-early", "--yes"], inGreek());
    expect(yes.exit).toBe(2);
    expect(yes.err).toContain("δεν περιμένει εσένα");
    const no = await shop.cli(["evolve", "reject", "cand-early", "--yes"]);
    expect(no.exit, no.err).toBe(0);
    expect(await statusOf("cand-early")).toBe("rejected");
    // What is refused already cannot be refused again.
    expect((await shop.cli(["evolve", "reject", "cand-early", "--yes"])).exit).toBe(2);
  });

  it("says in the language of the person why the gate has refused it", async () => {
    await changes.propose("cand-three", RULE, ruleOf("Γράφε μόνο κεφαλαία"));
    await changes.decide("cand-three", "reject");
    const [el, en] = [
      await shop.cli(["evolve", "show", "cand-three"], inGreek()),
      await shop.cli(["evolve", "show", "cand-three"]),
    ];
    expect(el.out).toMatch(/Επειδή +άλλες εργασίες έγιναν χειρότερες/);
    expect(el.out).toContain("✗ άλλες εργασίες έγιναν χειρότερες");
    expect(en.out).toContain("✗ για τη σύγκριση");
  });
});

describe("a correction of the person", () => {
  it("waits for the yes from the beginning, and is in use at once", async () => {
    await changes.propose("lesson-short", RULE, ruleOf("Γράφε σύντομα"), "lesson-short");
    const seen = await shop.cli(["evolve"], inGreek());
    expect(seen.out).toMatch(/lesson-short.*\? περιμένει το ναι σου/);
    const yes = await shop.cli(["evolve", "approve", "lesson-short", "--yes"]);
    expect(yes.exit, yes.err).toBe(0);
    expect(yes.err).toContain("It comes from a correction of yours");
    expect(yes.err).toMatch(/RULE\.md {2}new\n.*\+ ---\n.*\n.*\n.*\+ - Γράφε σύντομα\n/);
    expect(yes.out).toContain("It is in use from the next conversation on.");
    expect(await statusOf("lesson-short")).toBe("promoted");
    const server = await shop.modelSays([says(text("Έτοιμο."))]);
    await shop.cli(["run", "Τι κάνει το έργο;", "-m", "ask"]);
    expect(JSON.stringify(server.player.requests[0]?.request)).toContain("- Γράφε σύντομα");
  });
});

describe("/evolve", () => {
  it("shows a page, and takes a yes or a no with one key after everything was shown", async () => {
    const at = new Opened(shop);
    await at.desk.open();
    await changes.propose("cand-screen", SETTING, settingOf(0.7, 1_500));
    await changes.decide("cand-screen", "accept");
    await changes.step("promotion.start_shadow", "cand-screen");
    await at.desk.submit("/evolve");
    const [page] = at.of("page");
    expect(page?.text).toContain("1 waits for you");
    const saying = at.desk.submit("/evolve approve cand-screen");
    expect(await at.asks()).toContain("Why: Χάνει τον κλάδο μετά τη σύμπτυξη");
    expect(at.question?.shown.title).toBe("Use this from now on?");
    expect(at.question?.shown.text).toContain("✓ nothing else got worse");
    expect(at.question?.shown.text).toContain('+   "trigger_ratio": 0.7');
    at.answers(true);
    await saying;
    expect(await statusOf("cand-screen")).toBe("approved");
    expect(at.lines.at(-1)).toContain("It is watched first and then tried.");
    await at.desk.submit("/evolve reject cand-screen");
    expect(at.lines.at(-1)).toContain("does not wait for you");
    await changes.reject("cand-screen");
    await changes.propose("lesson-no", RULE, ruleOf("Γράφε αγγλικά"), "lesson-no");
    const refusing = at.desk.submit("/evolve reject last");
    expect(await at.asks()).toContain(RULE);
    at.answers(true);
    await refusing;
    expect(await changes.story("lesson-no")).toMatchObject({
      status: "rejected",
      reason: "OWNER_NO",
    });
  });
});

describe("history", () => {
  it("has the tasks and, below them, what came into use or may still come", async () => {
    const both = await shop.cli(["history"]);
    expect(both.exit, both.err).toBe(0);
    expect(both.out).toMatch(/^Tasks\n/);
    expect(both.out).toMatch(/What the harness changed in itself\nlesson-short .*✓ in use/);
    expect(both.out).not.toContain("cand-two");
    const { runs, changes: listed } = (await shop.cli(["history", "--json"])).json() as {
      runs: unknown[];
      changes: { candidate: { candidate_id: string } }[];
    };
    expect(runs.length).toBeGreaterThan(1);
    expect(listed.map(({ candidate }) => candidate.candidate_id)).toEqual(["lesson-short"]);
  });

  it("has only the changes, also the refused ones, or only some of the tasks", async () => {
    const only = await shop.cli(["history", "--changes", "--limit", "5"], inGreek());
    expect(only.out.trim().split("\n")).toHaveLength(5);
    expect(only.out).toMatch(/cand-three .*✗ δεν μπήκε/);
    const open = await shop.cli(["history", "--open", "--json"]);
    expect(open.json()).toEqual({ runs: [] });
    const wrong = await shop.cli(["history", "--changes", "--all"]);
    expect([wrong.exit, wrong.err]).toEqual([2, expect.stringContaining("--changes")]);
  });
});

describe("the brake", () => {
  it("is told with the words that let it go, after five bad changes in a row", async () => {
    // The ones that the person has refused above count, too.
    expect((await shop.cli(["evolve", "release", "all", "--yes"])).exit).toBe(0);
    for (const number of [1, 2, 3, 4, 5]) {
      if (number === 5) {
        // Nobody is stopped yet. The count would begin anew all the same, so that needs a yes, too.
        const early = await shop.cli(["evolve", "release", "all"]);
        expect([early.exit, early.out]).toEqual([3, ""]);
        expect(early.err).toContain("! Not stopped, after 4 bad changes: every model");
      }
      const id = `cand-bad${number}`;
      await changes.propose(id, `rule.bad${number}`, ruleOf(`Κακή ιδέα ${number}`));
      await changes.decide(id, "reject");
    }
    const held = await shop.cli(["evolve"], inGreek());
    expect(held.out).toContain("! Σταμάτησε μετά από 5 κακές αλλαγές: κάθε μοντέλο");
    expect(held.out).toContain("evolve release MODEL ή all");
    const more = changes.propose("cand-more", "rule.more", ruleOf("Άλλη ιδέα"));
    await expect(more).rejects.toMatchObject({ code: "ERR_CHANGE_BRAKE" });

    // Nobody sits here, and then somebody who says no: it stays stopped.
    const alone = await shop.cli(["evolve", "release", "all"]);
    expect([alone.exit, alone.out]).toEqual([3, ""]);
    expect(alone.err).toContain("! Stopped after 5 bad changes: every model");
    expect(alone.err).toContain("The newest of them: cand-bad5, cand-bad4");
    expect(alone.err).toContain("--yes");
    const no = await shop.cli(["evolve", "release", "all"], answers(["Let it go on?", "n"]));
    expect([no.exit, no.out]).toEqual([3, ""]);
    expect(no.err).toContain("nothing was changed");
    // One that has not failed is not stopped, so nobody is asked about it.
    const other = await shop.cli(["evolve", "release", "replay/never-failed"]);
    expect(other.exit, other.err).toBe(0);
    expect(other.out).toContain("was not stopped: replay/never-failed");
    const again = changes.propose("cand-more", "rule.more", ruleOf("Άλλη ιδέα"));
    await expect(again).rejects.toMatchObject({ code: "ERR_CHANGE_BRAKE" });

    const free = await shop.cli(
      ["evolve", "release", "all"],
      inGreek(answers(["Να συνεχίσει;", "ναι"])),
    );
    expect(free.exit, free.err).toBe(0);
    expect(free.out).toContain("✓ συνεχίζει: κάθε μοντέλο");
    expect(free.out).toContain("Κανένα μοντέλο δεν έχει σταματήσει.");
    await changes.propose("cand-more", "rule.more", ruleOf("Άλλη ιδέα"));
  });
});
