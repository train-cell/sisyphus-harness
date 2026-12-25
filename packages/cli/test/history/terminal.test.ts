/**
 * The changes of the harness in the hands of a person: the real program in a pseudo terminal with the real kernel, in Greek and in English, in
 * a small window and in a usual one (plan §4 rule 6, §7.4, §10.4, H12, H13).
 */
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { closeReplays, says, text } from "../../../runtime/test/support/replay.ts";
import { cells } from "../../src/show/look.ts";
import { Changes, learnedOf, RULE, ruleOf, SETTING, settingOf } from "../support/changes.ts";
import { Workshop } from "../support/workshop.ts";
import { type Given, pause, Terminal } from "../tui/support/pty.ts";
import { KEY } from "../tui/support/virtual.ts";

// Whole programs start here, and a busy computer takes its time.
vi.setConfig({ testTimeout: 90_000, hookTimeout: 60_000 });
/** On the screen a question counts only when it was there long enough to be read. */
const SETTLED_MS = 900;
const GREEK = { LANG: "el_GR.UTF-8" };
let shop: Workshop;
let changes: Changes;
const open: Terminal[] = [];
beforeAll(async () => {
  shop = await Workshop.open({ keepsSecrets: true });
  changes = await Changes.in(shop);
  await shop.scene([says(text("Έτοιμο."))]);
  await changes.taught("lesson-first", RULE, ruleOf("Γράφε σύντομα"));
  await changes.taught("lesson-second", RULE, ruleOf("Γράφε σύντομα", "Βάλε πάντα emoji"));
  await changes.tried("cand-setting", SETTING, settingOf(0.6, 900));
  await changes.propose(
    "lesson-waits",
    "rule.learned-tabs",
    learnedOf("shop", "Βάζε δύο κενά"),
    "lesson-waits",
  );
  // The gate refuses it, so the brake has something to say too.
  for (const number of [1, 2, 3, 4, 5]) {
    const id = `cand-bad${number}`;
    await changes.propose(id, `rule.bad${number}`, ruleOf(`Κακή ιδέα ${number}`));
    await changes.decide(id, "reject");
  }
});
afterEach(async () => {
  for (const terminal of open.splice(0)) await terminal.close();
  await closeReplays();
});
afterAll(() => shop.close());

function start(given: Given): Terminal {
  const terminal = new Terminal(shop, given);
  open.push(terminal);
  return terminal;
}
const statusOf = async (id: string) => (await changes.story(id)).status;

describe.each([
  ["en", 48],
  ["en", 80],
  ["el", 48],
  ["el", 80],
] as const)("in %s with %i columns", (language, columns) => {
  const env = language === "el" ? GREEK : {};
  it.each([
    ["evolve"],
    ["history --changes"],
    ["evolve show lesson-second"],
    ["evolve show cand-setting"],
    ["evolve show cand-bad1"],
    ["evolve show lesson-waits"],
  ])("%s has its place, and no sentence of the program is cut", async (command) => {
    const at = start({ words: command.split(" "), columns, rows: 60, env });
    const { code, isSame } = await at.ended;
    expect({ code, isSame }).toEqual({ code: 0, isSame: true });
    at.save(`${language}-${columns}-${command.replaceAll(" ", "-")}`);
    for (const line of at.screen.lines) expect(cells(line), line).toBeLessThanOrEqual(columns);
    expect(at.text).not.toContain("…");
  });
});

describe("a question", () => {
  const ask = (command: string) => start({ words: command.split(" "), env: GREEK });
  const QUESTION = "Να μπει σε χρήση; [y/N]";

  it("changes nothing when the window is closed before the answer", async () => {
    const at = ask("evolve approve lesson-waits");
    await at.sees(QUESTION);
    expect(at.text).toContain("Βάζε δύο κενά");
    at.hangup();
    await at.ended;
    expect(await statusOf("lesson-waits")).toBe("staged");
  });

  it("changes nothing after Ctrl-C or an empty line, and says so", async () => {
    for (const key of [KEY.ctrlC, KEY.enter]) {
      const at = ask("evolve approve lesson-waits");
      await at.sees(QUESTION);
      at.type(key);
      const { code, isSame } = await at.ended;
      expect(isSame).toBe(true);
      expect(code).not.toBe(0);
      expect(at.text).toContain("δεν άλλαξε τίποτα");
      expect(await statusOf("lesson-waits")).toBe("staged");
    }
  });

  it("that two windows have asked is answered once, and the second one hears what holds", async () => {
    const [one, other] = [ask("evolve approve lesson-waits"), ask("evolve reject lesson-waits")];
    await one.sees(QUESTION);
    await other.sees("Να απορριφθεί; [y/N]");
    one.type("ναι", KEY.enter);
    expect((await one.ended).code).toBe(0);
    expect(one.text).toContain("Ισχύει από την επόμενη συνομιλία.");
    other.type("ναι", KEY.enter);
    expect((await other.ended).code).not.toBe(0);
    expect(other.text).toContain("η αλλαγή αυτή δεν περιμένει εσένα: είναι «σε χρήση»");
    expect(await statusOf("lesson-waits")).toBe("promoted");
  });

  it("about a way back does not take along what has come since", async () => {
    const at = ask("undo lesson-first");
    await at.sees("Να αναιρεθούν όλα αυτά; [y/N]");
    expect(at.text).toContain("lesson-second: Κρατά και τον κλάδο");
    const lines = ruleOf("Γράφε σύντομα", "Βάλε πάντα emoji", "Μέτρα δύο φορές");
    await changes.taught("lesson-third", RULE, lines);
    at.type("ναι", KEY.enter);
    expect((await at.ended).code).not.toBe(0);
    expect(at.text).toContain("στο μεταξύ ήρθε κι άλλη αλλαγή");
    for (const id of ["lesson-first", "lesson-second", "lesson-third"])
      expect(await statusOf(id)).toBe("promoted");
  });
});

it("line by line, a change is read whole and refused with one word, in Greek too", async () => {
  await changes.propose("lesson-plain", RULE, ruleOf("Γράφε αγγλικά"), "lesson-plain");
  const at = start({ words: ["tui", "--plain"], env: GREEK, columns: 48 });
  await at.hears("last: ");
  at.type("/evolve approve lesson-plain", KEY.enter);
  await at.hears("Να μπει σε χρήση;");
  await pause(SETTLED_MS);
  expect(at.screen.raw).toContain("- Γράφε αγγλικά");
  expect(at.screen.raw).toContain("ο έλεγχος είναι το ναι σου");
  at.type("όχι", KEY.enter);
  await at.hears("δεν άλλαξε τίποτα");
  expect(await statusOf("lesson-plain")).toBe("staged");
  at.type("/evolve reject lesson-plain", KEY.enter);
  await at.hears("Να απορριφθεί;");
  await pause(SETTLED_MS);
  at.type("ναι", KEY.enter);
  await at.hears("✓ απορρίφθηκε");
  at.save("plain-el-48");
  expect(await statusOf("lesson-plain")).toBe("rejected");
  at.type("/quit", KEY.enter);
  expect((await at.ended).code).toBe(0);
});

it("in an open conversation what another window takes back is gone with the next answer", async () => {
  const server = await shop.modelSays([says(text("Πρώτη.")), says(text("Δεύτερη."))]);
  const asked = (index: number) => JSON.stringify(server.player.requests[index]?.request);
  const at = start({ words: ["tui"] });
  await at.sees("no run yet");
  at.type("Πες κάτι", KEY.enter);
  await at.sees("Πρώτη.");
  await at.sees("succeeded");
  expect(asked(0)).toContain("Βάλε πάντα emoji");

  const back = start({ words: ["undo", "lesson-second", "--reason", "κουράζει"], env: GREEK });
  await back.sees("Να αναιρεθούν όλα αυτά; [y/N]");
  back.type("ναι", KEY.enter);
  expect((await back.ended).code).toBe(0);
  expect(back.text).toContain("Από την επόμενη απάντηση");

  await pause(SETTLED_MS);
  at.type("Και κάτι ακόμη", KEY.enter);
  await at.sees("Δεύτερη.");
  expect(asked(1)).not.toContain("Βάλε πάντα emoji");
  expect(asked(1)).toContain("Γράφε σύντομα");
  at.type("/undo cand-setting", KEY.enter);
  await at.sees("Take this back?");
  await pause(SETTLED_MS);
  at.save("undo-on-the-screen");
  at.type("y");
  await at.sees("taken back: Κρατά και τον κλάδο");
  expect(await statusOf("cand-setting")).toBe("rolled_back");
  at.type("/quit", KEY.enter);
  expect((await at.ended).code).toBe(0);
});
