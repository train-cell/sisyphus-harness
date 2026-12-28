/** A question of the model on the screen: a number or an arrow marks a choice, Enter gives it, and everything else is an answer in own words (plan §7.6). */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { told } from "./support/events.ts";
import {
  closeScreens,
  HERE,
  never,
  type Opened,
  opened,
  settle,
  shown,
  startClock,
  width,
} from "./support/screen.ts";
import { KEY } from "./support/virtual.ts";

beforeEach(startClock);
afterEach(closeScreens);

const CHOICES = ["SQLite, σε ένα αρχείο", "PostgreSQL", "Καμία βάση"];
async function asked(
  {
    question = "Ποια βάση θέλεις;",
    choices = CHOICES,
  }: { question?: string; choices?: string[] } = {},
  columns = 80,
  rows = 24,
): Promise<Opened> {
  const at = await opened(columns, rows);
  at.desk.task = HERE;
  at.view.begins({ runId: "run-1", goal: "Διάλεξε", contextWindow: null });
  at.view.show(told()("status", { phase: "asks", question, choices }));
  await settle();
  return at;
}
/** The person has read it. */
const read = () => settle(800);
const screen = (at: Opened) => at.terminal.screen.text;
const type = async (at: Opened, ...keys: string[]) => {
  for (const key of keys) {
    at.terminal.type(key);
    await settle();
  }
};

describe("a question of the model", () => {
  it("stands above the line with its choices, and the first one is marked", async () => {
    const at = await asked();
    expect(screen(at)).toContain("? The model asks you");
    expect(screen(at)).toContain("› 1. SQLite, σε ένα αρχείο");
    expect(screen(at)).toContain("  2. PostgreSQL");
    expect(at.terminal.screen.title).toContain("waits for you");
  });

  it("is answered by a number and Enter, once, and leaves the screen at once", async () => {
    const at = await asked();
    await read();
    await type(at, "2");
    expect(screen(at)).toContain("› 2. PostgreSQL");
    expect(at.said).toEqual([]);
    await type(at, KEY.enter, KEY.enter);
    expect(at.said).toEqual(["answers PostgreSQL"]);
    expect(screen(at)).not.toContain("The model asks you");
  });

  it("is answered by the arrows, which stay on the list", async () => {
    const at = await asked();
    await read();
    await type(at, KEY.up, KEY.down, KEY.down, KEY.down, KEY.enter);
    expect(at.said).toEqual(["answers Καμία βάση"]);
  });

  it("takes own words from the line, also when they begin with a number of the list", async () => {
    const at = await asked();
    await read();
    await type(at, "2", " ", "ή", " ", "3");
    expect(screen(at)).toContain("2 ή 3");
    await type(at, KEY.enter);
    expect(at.said).toEqual(["submit 2 ή 3"]);
  });

  it("gets no answer with Esc, and that stops nothing", async () => {
    const at = await asked();
    await type(at, KEY.esc);
    expect(at.said).toEqual(["answers null"]);
    // The key is still held down.
    at.terminal.type(KEY.esc);
    await settle();
    expect(at.said).toEqual(["answers null"]);
  });

  it("is not answered by an Enter that was meant for something else", async () => {
    const at = await asked();
    await type(at, KEY.enter);
    expect(at.said).toEqual([]);
    expect(screen(at)).toContain("read it first");
    await read();
    await type(at, KEY.enter);
    expect(at.said).toEqual(["answers SQLite, σε ένα αρχείο"]);
  });

  it("without choices is answered in the line alone", async () => {
    const at = await asked({ question: "Πώς να το πω;", choices: [] });
    await read();
    await type(at, "1", KEY.enter);
    expect(at.said).toEqual(["submit 1"]);
  });

  it("stays when the call of an earlier one ends, and when a call that asked nobody is refused", async () => {
    const at = await asked();
    const say = told();
    at.view.show(say("status", { phase: "asks_over", answer: "answered" }));
    at.view.show(say("status", { phase: "asks", question: "Πού;", choices: ["Εδώ", "Αλλού"] }));
    at.view.show(say("tool_result", { turn: 1, call: 0, tool: "ask", ok: true }));
    const refused = { turn: 1, call: 2, tool: "ask", ok: false, code: "ERR_ASKED_ENOUGH" };
    at.view.show(say("tool_result", refused));
    await settle();
    expect(screen(at)).toContain("› 1. Εδώ");
  });

  it("leaves the screen when it was answered in another place, also when it came through tool_search", async () => {
    const at = await asked();
    at.view.show(told()("status", { phase: "asks_over", answer: "answered" }));
    await settle();
    expect(screen(at)).not.toContain("The model asks you");
    expect(at.terminal.screen.title).not.toContain("waits for you");
  });

  it("stands there again when the answer did not arrive", async () => {
    const at = await asked();
    // stands in: a kernel that does not answer in this moment, so the words do not arrive.
    at.desk.answerAsked = async () => false;
    await read();
    await type(at, "2", KEY.enter);
    await settle();
    expect(screen(at)).toContain("The model asks you");
  });

  it("leaves the screen when somebody goes on with the run, which asks anew", async () => {
    const at = await asked();
    at.view.show(told()("status", { phase: "resumed" }));
    await settle();
    expect(screen(at)).not.toContain("The model asks you");
  });

  it("waits behind a question about a right", async () => {
    const at = await asked();
    const answer = at.screen.ask(shown([{ name: "command", text: "ls" }]), never);
    await settle();
    expect(screen(at)).not.toContain("The model asks you");
    // Esc stops the task, as it does at every question about a right, and is no answer to the one that nobody sees.
    await read();
    await type(at, KEY.esc);
    expect(at.said).toEqual(["stop: stops"]);
    await type(at, "n");
    await settle(200);
    expect(await answer).toBe(false);
    expect(screen(at)).toContain("The model asks you");
  });

  it("cannot act through its words, and no line is wider than the terminal", async () => {
    const question = `${"λέξη ".repeat(60)}\u001b]0;evil\u0007`;
    const choices = ["α\u202eβ", `${"x".repeat(200)}`, "γ"];
    for (const [columns, rows] of [
      [80, 24],
      [40, 12],
      [24, 10],
    ] as const) {
      const at = await asked({ question, choices }, columns, rows);
      expect(at.terminal.screen.title).not.toContain("evil");
      expect(screen(at)).not.toContain("\u202e");
      for (const line of at.terminal.screen.lines) expect(width(line)).toBeLessThanOrEqual(columns);
      await read();
      // The last choice comes into sight when it is marked, also where the list is longer than its place.
      await type(at, "3");
      expect(screen(at)).toContain("› 3. γ");
    }
  });
});
