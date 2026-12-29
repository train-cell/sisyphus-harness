/** `undo` and `/undo`: a change that the harness has made in itself goes back, on a word of the person (plan §4 rule 6, §10.4, H12). */
import { appendFileSync, chmodSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { closeReplays, says, text } from "../../../runtime/test/support/replay.ts";
import { cells } from "../../src/show/look.ts";
import { Changes, RULE, ruleOf, SETTING, settingOf } from "../support/changes.ts";
import type { Around, Reply } from "../support/terminal.ts";
import { Workshop } from "../support/workshop.ts";
import { Opened } from "../tui/support/desk.ts";

let shop: Workshop;
let changes: Changes;
beforeAll(async () => {
  shop = await Workshop.open({ keepsSecrets: true });
  changes = await Changes.in(shop);
});
beforeEach(() => shop.scene([says(text("Έτοιμο."))]));
afterEach(closeReplays);
afterAll(() => shop.close());

const inGreek = (around: Around = {}): Around => ({
  ...around,
  env: { ...shop.env, LANG: "el_GR.UTF-8" },
});
const answers = (...replies: Reply[]): Around => ({ isTerminal: true, replies });
const rule = () => readFileSync(changes.liveFile(RULE, "RULE.md"), "utf8");
const statusOf = async (id: string) => (await changes.story(id)).status;

/** What the model reads in a new conversation. */
async function prompt(): Promise<string> {
  const server = await shop.modelSays([says(text("Έτοιμο."))]);
  const done = await shop.cli(["run", "Τι κάνει το έργο;", "-m", "ask"]);
  expect(done.exit, done.err).toBe(0);
  return JSON.stringify(server.player.requests[0]?.request);
}

describe("undo", () => {
  it("shows the change, asks once, and the model works with the earlier version again", async () => {
    await changes.taught("lesson-one", RULE, ruleOf("Γράφε σύντομα"));
    await changes.taught("lesson-two", RULE, ruleOf("Γράφε σύντομα", "Βάλε πάντα emoji"));
    expect(await prompt()).toContain("Βάλε πάντα emoji");

    // Nobody can be asked: the change is shown, and stays.
    const alone = await shop.cli(["undo", "lesson-two"]);
    expect(alone.exit).toBe(3);
    // Before the yes nothing says that it is done.
    expect(alone.err).toContain("To be taken back: Κρατά και τον κλάδο");
    expect(alone.err).not.toMatch(/^Taken back|✓/mu);
    expect(alone.err).toContain("--yes");
    const no = await shop.cli(["undo", "lesson-two"], answers(["Take this back?", "n"]));
    expect(no.exit).toBe(3);
    expect(no.err).toContain("nothing was changed");
    expect(await statusOf("lesson-two")).toBe("promoted");

    const yes = await shop.cli(["undo", "last"], inGreek(answers(["Να αναιρεθεί;", "ναι"])));
    expect(yes.exit, yes.err).toBe(0);
    expect(`${yes.out}${yes.err}`).toContain("Θα αναιρεθεί: Κρατά και τον κλάδο");
    expect(yes.out).toContain("✓ αναιρέθηκε: Κρατά και τον κλάδο");
    expect(yes.out).toContain("Από την επόμενη απάντηση δεν δουλεύει κανείς με αυτήν.\n");
    expect(await statusOf("lesson-two")).toBe("rolled_back");
    expect(rule()).not.toContain("emoji");
    const after = await prompt();
    expect(after).toContain("Γράφε σύντομα");
    expect(after).not.toContain("emoji");
  });

  it("says a second time that there is nothing left to take back", async () => {
    const again = await shop.cli(["undo", "lesson-two", "--yes"]);
    expect(again.exit).toBe(2);
    expect(again.err).toContain('this change is "taken back"');
  });

  it("names the later changes that stand on it, and takes them along", async () => {
    await changes.taught("lesson-base", RULE, ruleOf("Α"));
    await changes.taught("lesson-next", RULE, ruleOf("Α", "Β"));
    await changes.taught("lesson-last", RULE, ruleOf("Α", "Β", "Γ"));
    const asked = await shop.cli(
      ["undo", "lesson-base", "--reason", "δεν βοηθά", "--json"],
      answers(["Take all of this back?", "yes"]),
    );
    expect(asked.exit, asked.err).toBe(0);
    expect(asked.err).toMatch(/go with it:\n {2}lesson-last: .*\n {2}lesson-next: /);
    expect(asked.json()).toMatchObject({ status: "rolled_back", reason: "δεν βοηθά" });
    for (const id of ["lesson-next", "lesson-last"]) expect(await statusOf(id)).toBe("rolled_back");
    // The one before stands again.
    expect(rule()).toContain("Γράφε σύντομα");
  });

  it("does not write over a file that a person has edited, and says so", async () => {
    await changes.taught("lesson-mine", RULE, ruleOf("Από το πρόγραμμα"));
    const file = changes.liveFile(RULE, "RULE.md");
    chmodSync(file, 0o644);
    appendFileSync(file, "- Από μένα\n");
    const done = await shop.cli(["undo", "lesson-mine", "--yes"], inGreek());
    expect(done.exit).toBe(7);
    expect(done.out).toContain("με το χέρι");
    expect(done.out).toContain("undo lesson-mine --force-overwrite-drift");
    expect(rule()).toContain("Από μένα");
    expect(await statusOf("lesson-mine")).toBe("promoted");
  });

  it("writes over the edited file when the person asks for that, and says where the copy is", async () => {
    const words = ["undo", "lesson-mine", "--force-overwrite-drift"];
    const edited = rule();
    const no = await shop.cli(words, answers(["Take this back?", "n"]));
    expect([no.exit, rule()]).toEqual([3, edited]);
    expect(no.err).toContain("They are written over, and a copy of them stays.");
    // Somebody writes on while the question stands there: nobody has agreed to lose that.
    const meanwhile = await shop.cli(
      words,
      answers([
        "Take this back?",
        () => {
          appendFileSync(changes.liveFile(RULE, "RULE.md"), "- Και κάτι ακόμη\n");
          return "yes";
        },
      ]),
    );
    expect(meanwhile.exit).toBe(7);
    expect(rule()).toBe(`${edited}- Και κάτι ακόμη\n`);
    expect(await statusOf("lesson-mine")).toBe("promoted");

    const yes = await shop.cli([...words, "--json"], answers(["Take this back?", "yes"]));
    expect(yes.exit, yes.err).toBe(0);
    const { copy_of_edits } = yes.json() as { copy_of_edits: string };
    expect(readFileSync(join(copy_of_edits, "RULE.md"), "utf8")).toContain("Και κάτι ακόμη");
    expect(rule()).toContain("Γράφε σύντομα");
    expect(rule()).not.toContain("Από μένα");
    expect(await statusOf("lesson-mine")).toBe("rolled_back");
  });

  it("goes the ordinary way with that option when nobody has edited anything", async () => {
    await changes.taught("lesson-plain", RULE, ruleOf("Χωρίς αλλαγές με το χέρι"));
    const done = await shop.cli(
      ["undo", "lesson-plain", "--yes", "--force-overwrite-drift"],
      inGreek(),
    );
    expect(done.exit, done.err).toBe(0);
    expect(done.out).not.toContain("με το χέρι είναι στο");
    expect(rule()).toContain("Γράφε σύντομα");
  });

  it("works with every switch off, also for a change that is only on trial", async () => {
    const seen = await shop.cli(["run", "Τι κάνει το έργο;", "-m", "ask", "--json"]);
    const { run_id } = seen.json() as { run_id: string };
    const { contract } = await shop.at.system.call("run.get", { run_id });
    await changes.watched("cand-shadow", SETTING, settingOf(0.6, 900), contract.project.project_id);
    expect(await statusOf("cand-shadow")).toBe("shadow");
    expect((await shop.cli(["evolve", "off"])).exit).toBe(0);
    const done = await shop.cli(["undo", "cand-shadow", "--yes"]);
    expect(done.exit, done.err).toBe(0);
    expect(await statusOf("cand-shadow")).toBe("rolled_back");
    expect(await changes.live(SETTING)).toBeNull();
    expect((await shop.cli(["evolve", "on"])).exit).toBe(0);
  });

  it("refuses a name that fits none or more than one", async () => {
    const nobody = await shop.cli(["undo", "lesson-nobody", "--yes"]);
    expect([nobody.exit, nobody.err]).toEqual([2, expect.stringContaining("history --changes")]);
    const many = await shop.cli(["undo", "lesson", "--yes"], inGreek());
    expect(many.exit).toBe(2);
    expect(many.err).toMatch(/με «lesson» αρχίζουν \d+ αλλαγές/);
    // Less than four letters are no name.
    expect((await shop.cli(["undo", "les", "--yes"])).err).toContain("there is no change");
    expect((await shop.cli(["undo"])).exit).toBe(2);
  });
});

describe("/undo", () => {
  it("asks on the screen with the change and what goes with it, and one key takes them back", async () => {
    await changes.tried("cand-key", SETTING, settingOf(0.7, 900));
    await changes.tried("cand-key2", SETTING, settingOf(0.7, 1_200));
    const at = new Opened(shop);
    await at.desk.open();
    await at.desk.submit("/undo");
    expect(at.lines.at(-1)).toContain("/history shows them");
    const undoing = at.desk.submit("/undo cand-key2");
    expect(await at.asks()).toContain(`Part: setting for a model, ${SETTING}`);
    expect(at.question?.shown.title).toBe("Take this back?");
    at.answers(false);
    await undoing;
    expect(at.lines.at(-1)).toContain("nothing was changed");
    expect(await statusOf("cand-key2")).toBe("promoted");

    const wanted = shop.at.system.call("promotion.rollout", { candidate_id: "cand-key" });
    expect((await wanted).later).toEqual(["cand-key2"]);
    // The whole ID, although another one begins with it.
    const both = at.desk.submit("/undo cand-key");
    await at.asks();
    expect(at.question?.shown.text).toMatch(/go with it:\n {2}cand-key2: /);
    at.answers(true);
    await both;
    expect(await statusOf("cand-key")).toBe("rolled_back");
    expect(await statusOf("cand-key2")).toBe("rolled_back");
    expect(at.lines.join("\n")).toContain("✓ taken back");
    expect(await changes.live(SETTING)).toBeNull();
  });
});

it("stays inside the window in both languages", async () => {
  for (const columns of [48, 80]) {
    for (const around of [{ columns }, inGreek({ columns })]) {
      const shown = await shop.cli(["evolve", "show", "lesson-base"], around);
      expect(shown.exit, shown.err).toBe(0);
      for (const line of shown.out.split("\n"))
        expect(cells(line), line).toBeLessThanOrEqual(columns);
    }
  }
});
