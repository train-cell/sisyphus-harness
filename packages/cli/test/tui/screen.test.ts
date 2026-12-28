/** The interface on a terminal in memory: what a person sees at each width, and what their keys do (plan §14, H13, H15). */

import { BRAND } from "@harness/protocol";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { View } from "../../src/tui/view.ts";
import { receipt, told, usage } from "./support/events.ts";
import {
  ask,
  COMMAND,
  closeScreens,
  HERE,
  type Opened,
  opened,
  settle,
  shown,
  startClock,
  width,
} from "./support/screen.ts";
import { KEY, VirtualTerminal } from "./support/virtual.ts";

beforeEach(startClock);
afterEach(closeScreens);

describe("the first screen", () => {
  it.each([
    [40, 24],
    [60, 24],
    [80, 24],
    [120, 40],
  ])("answers the four questions at %i columns", async (columns, rows) => {
    const { terminal } = await opened(columns, rows, { hasArt: true });
    const { lines, text } = terminal.screen;
    for (const word of ["έργο", "main", "ask", "nothing works", "no run yet"])
      expect(text).toContain(word);
    for (const line of lines) expect(width(line)).toBeLessThanOrEqual(columns);
    expect(terminal.screen.isCursorOn).toBe(true);
    expect(terminal.screen.isAlternate).toBe(true);
  });

  it("draws the picture only for those who want it, and moves it only for those who want that", async () => {
    const drawn = /[▀▄█░▒▓]/;
    const with_ = await opened(80, 30, { hasArt: true, isStill: false });
    const first = with_.terminal.screen.text;
    expect(first).toMatch(drawn);
    await settle(400);
    expect(with_.terminal.screen.text).not.toBe(first);
    await settle(3_000);
    const { frames } = with_.terminal;
    await settle(3_000);
    // It has come to rest, and nothing is drawn for nobody.
    expect(with_.terminal.frames).toBe(frames);
    const without = await opened(80, 30, { hasArt: false, isStill: false });
    expect(without.terminal.screen.text).not.toMatch(drawn);
    const still = await opened(80, 30, { hasArt: true });
    const before = still.terminal.frames;
    await settle(3_000);
    expect(still.terminal.frames).toBe(before);
  });

  it("says the same with and without colors", async () => {
    const plain = await opened(80, 24, { hasArt: true });
    const colored = await opened(80, 24, { hasArt: true, colors: "full" });
    const words = (one: Opened) =>
      one.terminal.screen.text.replace(/[▀▄█░▒▓#%@*.:]/g, "").replace(/\s+/g, " ");
    expect(words(colored)).toBe(words(plain));
  });
});

describe("the line for words", () => {
  it("counts the columns of Greek with accents and of wide signs", async () => {
    const { terminal } = await opened();
    const before = terminal.screen.cursor.column;
    terminal.types("άΐ");
    await settle();
    expect(terminal.screen.cursor.column).toBe(before + 2);
    terminal.type("漢", "🙂", "α", "\u0301");
    await settle();
    expect(terminal.screen.cursor.column).toBe(before + 2 + 4 + 1);
  });

  it("sends with Enter, and while a task works the next key keeps the words for later", async () => {
    const { terminal, desk, said } = await opened();
    terminal.types("Φτιάξε το");
    terminal.type(KEY.enter);
    desk.task = HERE;
    terminal.types("όχι έτσι");
    terminal.type(KEY.enter);
    terminal.types("μετά αυτό");
    terminal.type(KEY.tab);
    expect(said).toEqual(["submit Φτιάξε το", "submit όχι έτσι", "queue μετά αυτό"]);
    await settle();
    expect(terminal.screen.text).not.toContain("μετά αυτό");
  });

  it("completes the names of commands with Tab, also two words and Greek ones", async () => {
    const { terminal, said } = await opened();
    terminal.types("/rev");
    await settle(300);
    expect(terminal.screen.text).toContain("what a run may do");
    terminal.type(KEY.tab);
    await settle(300);
    terminal.type(KEY.enter);
    await settle(300);
    expect(said.at(-1)?.trim()).toBe("submit /review");
    terminal.types("/models f");
    await settle(300);
    terminal.type(KEY.tab);
    await settle(300);
    terminal.type(KEY.enter);
    await settle(300);
    expect(said.at(-1)?.trim()).toBe("submit /models find");
    terminal.types("/έκ");
    await settle(300);
    terminal.type(KEY.tab, KEY.enter);
    await settle(300);
    expect(said.at(-1)?.trim()).toBe("submit /έκδοση");
  });

  it("sends whole words with one Enter, also when Tab could offer them", async () => {
    const { terminal, said } = await opened();
    terminal.types("/mode plan");
    await settle(300);
    expect(terminal.screen.text).toContain("→ plan");
    terminal.type(KEY.enter);
    expect(said).toEqual(["submit /mode plan"]);
    // A half word is completed first, so that nothing is sent that nobody has read.
    terminal.types("/mode acc");
    await settle(300);
    terminal.type(KEY.enter);
    await settle(300);
    expect(said).toHaveLength(1);
    expect(terminal.screen.text).toContain("/mode accept-edits");
    terminal.type(KEY.enter);
    expect(said.at(-1)).toBe("submit /mode accept-edits");
  });

  it("gets back words that could not be sent, before what is typed already", async () => {
    const { terminal, screen, said } = await opened();
    terminal.types("νέο");
    screen.putBack("παλιό");
    terminal.type(KEY.enter);
    expect(said).toEqual(["submit παλιό\nνέο"]);
  });
});

describe("the lines of a helper", () => {
  /** A task that works, and a helper of it into which the person looks. */
  async function looking(columns = 80) {
    const at = await opened(columns);
    const { view, desk } = at;
    const [task, helper] = [told(), told()];
    desk.task = HERE;
    view.begins({ runId: "run-1", goal: "Η εργασία", contextWindow: null });
    view.show(task("token_delta", { text: "Λόγια της εργασίας\n" }));
    const inside = new View();
    inside.onChange = () => view.onChange();
    inside.begins({ runId: "run-2", goal: "Τι γράφει το a.txt;", contextWindow: null });
    const leadBack = () => {
      const isThere = view.inside !== null;
      if (isThere) view.looksInto(null);
      return isThere;
    };
    Object.assign(desk, { leadBack });
    view.looksInto({ name: "helper 1", view: inside });
    await settle();
    return { ...at, inside, task, helper };
  }

  it("stand in the place of the task's, go on while the task works, and Esc leads back without a stop", async () => {
    const { terminal, inside, helper, task, view, said } = await looking();
    expect(terminal.screen.text).toContain("Τι γράφει το a.txt;");
    expect(terminal.screen.text).not.toContain("Λόγια της εργασίας");
    expect(terminal.screen.text).toContain("helper 1 · Esc leads back to the task");
    inside.show(helper("token_delta", { text: "Γράφει ένα\n" }));
    view.show(task("token_delta", { text: "Κι άλλα λόγια\n" }));
    await settle();
    expect(terminal.screen.text).toContain("Γράφει ένα");
    expect(terminal.screen.text).not.toContain("Κι άλλα λόγια");
    // The same press, still held down, does not stop the task.
    terminal.type(KEY.esc, KEY.esc);
    await settle(400);
    expect(said).toEqual([]);
    for (const words of ["Λόγια της εργασίας", "Κι άλλα λόγια"])
      expect(terminal.screen.text).toContain(words);
    expect(terminal.screen.text).not.toContain("Γράφει ένα");
    terminal.type(KEY.esc);
    expect(said).toEqual(["stop: stops"]);
  });

  it("fit in 40 columns, and Ctrl-C still stops the task", async () => {
    const { terminal, said } = await looking(40);
    for (const line of terminal.screen.lines) expect(width(line)).toBeLessThanOrEqual(40);
    expect(terminal.screen.text).toContain("helper 1");
    terminal.type(KEY.ctrlC);
    expect(said).toEqual(["stop: stops"]);
  });
});

describe("a stop", () => {
  it("is asked for by Esc or Ctrl-C, and the same once more leaves", async () => {
    for (const key of [KEY.esc, KEY.ctrlC]) {
      const { terminal, desk, said } = await opened();
      desk.task = HERE;
      terminal.type(key);
      await settle(400);
      terminal.type(key);
      expect(said).toEqual(["stop: stops", "stop: leave", "leave"]);
    }
  });

  it("does not leave when one long key press comes twice", async () => {
    const { terminal, desk, said } = await opened();
    desk.task = HERE;
    terminal.type(KEY.esc, KEY.esc);
    expect(said).toEqual(["stop: stops"]);
  });

  it("hears another key at once, because that is another press", async () => {
    const { terminal, desk, said } = await opened();
    desk.task = HERE;
    terminal.type(KEY.esc);
    desk.task = null;
    terminal.type(KEY.ctrlC);
    await settle();
    expect(said).toEqual(["stop: stops"]);
    expect(terminal.screen.text).toContain("Ctrl-C again leaves");
  });

  it("leaves without a task only after a second Ctrl-C, and clears the words before", async () => {
    const { terminal, said } = await opened();
    terminal.types("κάτι");
    terminal.type(KEY.ctrlC);
    await settle(400);
    expect(terminal.screen.text).not.toContain("κάτι");
    expect(said).toEqual([]);
    terminal.type(KEY.ctrlC);
    await settle(400);
    expect(terminal.screen.text).toContain("Ctrl-C again leaves");
    terminal.type(KEY.ctrlC);
    expect(said).toEqual(["leave"]);
  });

  it("is also Ctrl-D on an empty line", async () => {
    const { terminal, said } = await opened();
    terminal.type("α", KEY.ctrlD);
    expect(said).toEqual([]);
    terminal.type(KEY.backspace, KEY.ctrlD);
    expect(said).toEqual(["leave"]);
  });
});

describe("a question on the screen", () => {
  it("takes a yes only when it was there long enough to be read, and nothing follows the key", async () => {
    const at = await opened();
    const answers = ask(at);
    await settle(50);
    expect(at.terminal.screen.text).toContain("rm -rf δοκιμή");
    expect(at.terminal.screen.text).toMatch(/y yes.*n no.*l look closer/);
    at.terminal.type("y");
    await settle(200);
    expect(answers).toEqual([]);
    await settle(3_000);
    at.terminal.type("y");
    await settle(200);
    expect(answers).toEqual([true]);
    expect(at.terminal.screen.text).not.toContain("look closer");
  });

  it("takes no Enter, no pasted text and no word for a yes", async () => {
    const at = await opened();
    const answers = ask(at);
    await settle(3_000);
    at.terminal.type(KEY.enter);
    await settle(200);
    at.terminal.pastes("y\n");
    await settle(200);
    expect(answers).toEqual([]);
    expect(at.said).toEqual([]);
    at.terminal.type(KEY.backspace, KEY.backspace);
    await settle(3_000);
    at.terminal.types("yes");
    await settle(3_000);
    expect(answers).toEqual([]);
    // All three letters are in the line below.
    at.terminal.type(KEY.enter);
    expect(at.said).toEqual(["submit yes"]);
  });

  it("waits behind words that are half written until Tab brings it to the front", async () => {
    const at = await opened();
    at.terminal.types("μισ");
    const answers = ask(at);
    await settle(3_000);
    at.terminal.type("n");
    await settle(3_000);
    expect(answers).toEqual([]);
    expect(at.terminal.screen.text).toContain("Tab");
    at.terminal.type(KEY.tab);
    await settle(3_000);
    at.terminal.type("n");
    await settle(200);
    expect(answers).toEqual([false]);
    at.terminal.type(KEY.enter);
    expect(at.said).toEqual(["submit μισn"]);
  });

  it("knows the same keys of a Greek keyboard, and asks again where two could be meant", async () => {
    const at = await opened();
    const answers = ask(at);
    await settle(3_000);
    at.terminal.type("ν");
    await settle(3_000);
    expect(answers).toEqual([]);
    at.terminal.type("λ");
    await settle(200);
    expect(at.terminal.screen.text).toContain("abc123");
    await settle(3_000);
    at.terminal.type("υ");
    await settle(200);
    expect(answers).toEqual([true]);
  });

  it.each([40, 80])(
    "scrolls a long command at %i columns, and a yes waits until all of it was seen",
    async (columns) => {
      const at = await opened(columns, 24);
      const long = Array.from({ length: 60 }, (_, line) => `echo ${line} && \\`).join("\n");
      const answers = ask(at, shown([{ name: "command", text: `${long}\nrm τέλος` }]));
      await settle(3_000);
      expect(at.terminal.screen.text).toContain("echo 0");
      expect(at.terminal.screen.text).not.toContain("rm τέλος");
      at.terminal.type("y");
      await settle(3_000);
      expect(answers).toEqual([]);
      expect(at.terminal.screen.text).toContain("read all of it first");
      for (let page = 0; page < 12; page += 1) at.terminal.type(KEY.pageDown);
      await settle(3_000);
      expect(at.terminal.screen.text).toContain("rm τέλος");
      at.terminal.type("y");
      await settle(200);
      expect(answers).toEqual([true]);
    },
  );

  it.each([40, 80])("says the third answer where there is one, at %i columns", async (columns) => {
    const at = await opened(columns, 24);
    const answers = ask(at, shown(COMMAND, { always: true }));
    await settle(3_000);
    expect(at.terminal.screen.text).toContain("a always");
    at.terminal.type("a");
    await settle(200);
    expect(answers).toEqual(["always"]);
    const next = ask(at);
    await settle(3_000);
    expect(at.terminal.screen.text).not.toContain("a always");
    at.terminal.type("a");
    await settle(3_000);
    expect(next).toEqual([]);
  });

  it("shows the lines that a file would get", async () => {
    const at = await opened();
    const lines = [{ sign: "+" as const, old: null, now: 1, text: "νέα γραμμή" }];
    const change = { path: "a.txt", how: "new" as const, added: 1, removed: 0, lines, why: null };
    ask(at, shown([{ name: "what", text: "write" }], { change }));
    await settle(100);
    expect(at.terminal.screen.text).toContain("1 + νέα γραμμή");
  });

  it("goes when somebody else has answered, and a stop answers nothing", async () => {
    const at = await opened();
    const over = new AbortController();
    const answers = ask(at, shown(COMMAND), over.signal);
    await settle(1_000);
    over.abort();
    await settle(100);
    expect(answers).toEqual([null]);
    expect(at.terminal.screen.text).not.toContain("rm -rf");
    at.desk.task = HERE;
    const others = ask(at);
    await settle(1_000);
    at.terminal.type(KEY.esc);
    expect([others, at.said]).toEqual([[], ["stop: stops"]]);
  });

  it("stays whole when the terminal gets another size", async () => {
    const at = await opened(120, 40);
    ask(at);
    await settle(100);
    for (const [columns, rows] of [
      [40, 20],
      [60, 24],
      [80, 24],
    ] as const) {
      at.terminal.resize(columns, rows);
      await settle(200);
      const { lines, text } = at.terminal.screen;
      expect(text).toContain("rm -rf δοκιμή");
      expect(text).toMatch(/y yes/);
      for (const line of lines) expect(width(line)).toBeLessThanOrEqual(columns);
    }
  });
});

describe("a task on the screen", () => {
  function work(at: Opened) {
    const say = told();
    at.desk.task = HERE;
    at.view.begins({ runId: "run-1", goal: "Φτιάξε το", contextWindow: 128_000 });
    at.view.show(say("status", { phase: "request", turn: 1 }));
    return say;
  }

  it("shows the words as they come, and does not draw for each of them", async () => {
    const at = await opened();
    const say = work(at);
    await settle(200);
    const { frames } = at.terminal;
    for (let word = 0; word < 500; word += 1)
      at.view.show(say("token_delta", { text: `λ${word} ` }));
    await settle(100);
    expect(at.terminal.screen.text).toContain("λ499");
    expect(at.terminal.frames - frames).toBeLessThan(20);
  });

  it("has the calls, the tokens with what is left, and what waits", async () => {
    const at = await opened();
    const say = work(at);
    at.view.show(say("status", { phase: "answer", turn: 1, calls: 1, use: usage(1_200, 34) }));
    at.view.show(say("tool_start", { turn: 1, call: 0, tool: "bash", summary: "bash: npm test" }));
    at.view.waits("m1", "και γρήγορα", "steer");
    at.view.waits("m2", "μετά το άλλο", "queue");
    await settle(200);
    const { text } = at.terminal.screen;
    expect(text).toContain("… bash: npm test");
    expect(text).toMatch(/1\.23k tokens, 999k left/);
    expect(text).toContain("turn 1 of 60");
    expect(text).toMatch(/after this step.*και γρήγορα/);
    expect(text).toMatch(/after this task.*μετά το άλλο/);
    expect(text).toContain("Esc stops it");
  });

  it("has a place for the bar beside the words, so that it covers none", async () => {
    const at = await opened();
    work(at);
    at.view.page("page", Array.from({ length: 60 }, () => "λ".repeat(200)).join("\n"));
    await settle(200);
    at.terminal.type(KEY.pageUp);
    await settle(200);
    // The last line says that there is more, over the words.
    const lines = at.terminal.screen.lines.filter(
      (line) => line.includes("λ") && !line.includes("more below"),
    );
    expect(lines.some((line) => /[│┃]$/u.test(line))).toBe(true);
    for (const line of lines) expect(line).not.toMatch(/λ{80}/);
    const letters = lines.map((line) => line.replace(/[^λ]/g, "").length);
    expect(new Set(letters)).toEqual(new Set([79, 200 - 2 * 79]));
  });

  it("breaks the lines of a page below the place where their words begin", async () => {
    const at = await opened(40, 24);
    at.view.page("page", `project     έργο\n            /Users/example/${"φάκελος".repeat(6)}`);
    await settle(200);
    const { lines } = at.terminal.screen;
    const from = lines.findIndex((line) => line.startsWith("project     "));
    expect(lines[from + 1]).toMatch(/^ {12}\/Users/);
    expect(lines[from + 2]).toMatch(/^ {12}\S/);
  });

  it("opens and closes what was changed", async () => {
    const at = await opened();
    work(at);
    const lines = [{ sign: "+" as const, old: null, now: 1, text: "νέα γραμμή" }];
    at.view.changed([{ path: "a.txt", how: "new", added: 1, removed: 0, lines, why: null }]);
    at.view.ends(receipt());
    at.desk.task = null;
    await settle(200);
    expect(at.terminal.screen.text).toContain("▸ a.txt");
    at.terminal.type(KEY.ctrlO);
    await settle(200);
    expect(at.terminal.screen.text).toContain("1 + νέα γραμμή");
    at.terminal.type(KEY.ctrlO);
    await settle(200);
    expect(at.terminal.screen.text).not.toContain("νέα γραμμή");
    at.screen.toggleChanges("a.txt");
    await settle(200);
    expect(at.terminal.screen.text).toContain("1 + νέα γραμμή");
  });

  it("lets nothing of the model obey the terminal", async () => {
    const at = await opened();
    const say = work(at);
    const evil = "\u001b[2J\u001b]0;evil\u0007\u001b[?1049l";
    at.view.show(say("token_delta", { text: `πριν${evil}μετά` }));
    at.view.show(
      say("tool_start", { turn: 1, call: 0, tool: "bash", summary: `bash: echo ${evil}` }),
    );
    at.view.page("page", `σελίδα${evil}`);
    await settle(200);
    expect(at.terminal.screen.title).not.toContain("evil");
    expect(at.terminal.screen.isAlternate).toBe(true);
    expect(at.terminal.screen.text).toContain("έργο");
  });
});

describe("the terminal", () => {
  it("is given back as it was", async () => {
    const terminal = new VirtualTerminal(80, 24);
    terminal.write(`$ ${BRAND.command}\r\n`);
    const at = await opened(80, 24, { hasArt: true });
    at.screen.stop();
    const { screen } = at.terminal;
    expect([screen.isAlternate, screen.isCursorOn, [...screen.modes]]).toEqual([false, true, []]);
    expect(screen.mainText.trim()).toBe("");
    // A second end does nothing more.
    const { raw } = screen;
    at.screen.stop();
    expect(screen.raw).toBe(raw);
  });

  it("goes to the shell with Ctrl-Z, and comes back with the same words in the line", async () => {
    const at = await opened();
    at.terminal.types("μισή πρόταση");
    at.terminal.type("\u001a");
    const { screen } = at.terminal;
    expect(at.said).toEqual(["suspend"]);
    expect([screen.isAlternate, screen.isCursorOn, [...screen.modes]]).toEqual([false, true, []]);
    // Nobody comes back in the same moment.
    await settle();
    at.wakes();
    await settle();
    expect(screen.isAlternate).toBe(true);
    expect(screen.text).toContain("μισή πρόταση");
    // The same for a signal from another program. Nobody hears it but the listeners.
    process.emit("SIGTSTP", "SIGTSTP");
    expect(at.said).toEqual(["suspend", "suspend"]);
    // Whoever ends it meanwhile does not get the screen back.
    at.screen.stop();
    at.wakes();
    expect(screen.isAlternate).toBe(false);
  });

  it("lends the terminal to the person's own editor, also while a task works, and has its words afterwards", async () => {
    const at = await opened();
    at.desk.task = HERE;
    at.terminal.types("μισή");
    at.terminal.type("\u0007");
    const { screen } = at.terminal;
    expect(at.said).toEqual(["edit μισή"]);
    expect([screen.isAlternate, screen.isCursorOn, [...screen.modes]]).toEqual([false, true, []]);
    // What works goes on. A question of it comes with the screen, and Ctrl-C was typed for the editor.
    const answers = ask(at);
    at.view.note("κάτι έγινε");
    at.screen.interrupt();
    await settle(3_000);
    expect([answers, screen.isAlternate]).toEqual([[], false]);
    expect(at.said).toEqual(["edit μισή"]);
    at.wrote({ text: "ολόκληρη\nσε δύο γραμμές" });
    await settle();
    expect(screen.isAlternate).toBe(true);
    for (const part of ["ολόκληρη", "σε δύο γραμμές", "κάτι έγινε", "rm -rf δοκιμή"])
      expect(screen.text).toContain(part);
    // The question has the keys now, and no editor may cover it.
    at.terminal.type("\u0007");
    await settle();
    expect(at.said).toHaveLength(1);
    expect(screen.text).toContain("answer the question first");
    expect(answers).toEqual([]);
  });

  it("keeps the words when the editor did not work, and is not drawn again when the program has ended", async () => {
    const at = await opened();
    at.terminal.types("μισή πρόταση");
    at.terminal.type("\u0007");
    at.wrote({ why: "the editor has ended with exit 1" });
    await settle();
    expect(at.terminal.screen.text).toContain("μισή πρόταση");
    expect(at.terminal.screen.text).toContain("ended with exit 1");
    at.terminal.type("\u0007");
    at.screen.stop();
    expect(at.said.at(-1)).toBe("the editor is ended");
    at.wrote({ text: "αργά" });
    await settle();
    expect(at.terminal.screen.isAlternate).toBe(false);
  });

  it("finds what was typed before by a few words of it, and each further press goes back", async () => {
    const at = await opened();
    const { screen } = at.terminal;
    at.terminal.types("Έλεγχος τώρα");
    at.terminal.type(KEY.enter);
    at.terminal.types("ελεγχο");
    at.terminal.type("\u0012");
    await settle();
    expect(screen.text).toContain("Έλεγχος τώρα");
    expect(screen.text).toContain("1 of 3 with “ελεγχο”");
    at.terminal.type("\u0012");
    await settle();
    expect(screen.text).toContain("Διόρθωσε τον έλεγχο");
    at.terminal.type("\u0012");
    await settle();
    at.terminal.type("\u0012");
    await settle();
    expect(screen.text).toContain("Τι κάνει ο Έλεγχος;");
    expect(screen.text).toContain("that was the oldest one");
    // Another word begins another search.
    at.terminal.types(" xyz");
    at.terminal.type("\u0012");
    await settle();
    expect(screen.text).toContain("Τι κάνει ο Έλεγχος; xyz");
    expect(screen.text).toContain("nothing that you have typed here");
    expect(at.said).toEqual(["submit Έλεγχος τώρα"]);
    // Whoever types on before the record has answered keeps their words.
    at.terminal.type("\u0003");
    at.terminal.types("build");
    at.terminal.type("\u0012", "!");
    await settle();
    expect(screen.text).toContain("build!");
    expect(screen.text).not.toContain("Fix the build");
  });

  it("stays when a task works in it, because the task would be lost", async () => {
    const at = await opened();
    at.desk.task = HERE;
    at.terminal.type("\u001a");
    await settle();
    expect(at.said).toEqual([]);
    expect(at.terminal.screen.text).toContain("a task works here");
  });

  it("is told when the drawing itself breaks, once", async () => {
    const at = await opened();
    // stands in: a mistake in the drawing, which nobody knows of now
    Object.defineProperty(at.desk, "place", {
      get: () => {
        throw new Error("broken picture");
      },
    });
    at.view.note("κάτι");
    await settle(300);
    at.view.note("κι άλλο");
    await settle(300);
    expect(at.said).toEqual(["crash broken picture"]);
  });
});
