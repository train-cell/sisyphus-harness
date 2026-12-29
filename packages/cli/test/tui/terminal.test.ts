/**
 * The interface as a person has it: the real program in a pseudo terminal, with the real kernel and a model that says what the test
 * wants (plan §14, H13, H15). What the keys mean in detail is tested on a terminal in memory. Here it is the whole way.
 */
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { BRAND } from "@harness/protocol";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { closeReplays, says, text } from "../../../runtime/test/support/replay.ts";
import { bash, Workshop, writes } from "../support/workshop.ts";
import { ELSEWHERE, IN_DRAWING } from "./support/breaking-words.ts";
import { columnsOf } from "./support/emulator.ts";
import { type Given, pause, Terminal } from "./support/pty.ts";
import { KEY } from "./support/virtual.ts";

// Whole programs start here, and a busy computer takes its time.
vi.setConfig({ testTimeout: 90_000, hookTimeout: 60_000 });
const SETTLED_MS = 900;
let shop: Workshop;
const open: Terminal[] = [];
beforeAll(async () => {
  shop = await Workshop.open();
});
afterEach(async () => {
  for (const terminal of open.splice(0)) await terminal.close();
  await closeReplays();
});
afterAll(() => shop.close());

function start(given: Given = {}): Terminal {
  const terminal = new Terminal(shop, given);
  open.push(terminal);
  return terminal;
}
const letters = new Intl.Segmenter(undefined, { granularity: "grapheme" });
const width = (line: string) =>
  [...letters.segment(line)].reduce((sum, { segment }) => sum + columnsOf(segment), 0);

/** Everything that the program has changed in the terminal is as before. */
async function givenBack(terminal: Terminal): Promise<number> {
  const { code, isSame } = await terminal.ended;
  const { screen } = terminal;
  expect({
    isSame,
    isAlternate: screen.isAlternate,
    isCursorOn: screen.isCursorOn,
    modes: [...screen.modes],
    keyboards: screen.keyboards,
    modifyOtherKeys: screen.modifyOtherKeys,
  }).toEqual({
    isSame: true,
    isAlternate: false,
    isCursorOn: true,
    modes: [],
    keyboards: 0,
    modifyOtherKeys: false,
  });
  return code;
}

/** A question is there, and long enough to be read. */
async function asks(terminal: Terminal): Promise<void> {
  await terminal.sees("look closer");
  await pause(SETTLED_MS);
}

describe("a task in the terminal", () => {
  it.each([
    [40, 30],
    [60, 30],
    [80, 30],
    [120, 40],
  ])("goes from the goal over a question to the receipt at %i columns", async (columns, rows) => {
    await shop.scene([
      bash("touch 'νέο αρχείο.txt' && echo έτοιμο", "c1"),
      says(text("Έγινε: **το αρχείο** είναι εκεί, 漢字 μαζί.")),
    ]);
    const at = start({ columns, rows, words: columns === 120 ? ["tui"] : [] });
    await at.sees("no run yet");
    at.save(`${columns}-1-start`);
    at.type("Φτιάξε ένα νέο αρχείο", KEY.enter);
    await at.sees("look closer");
    await pause(SETTLED_MS);
    at.save(`${columns}-2-question`);
    expect(at.text.replace(/\s+/g, " ")).toContain("touch 'νέο αρχείο.txt' && echo έτοιμο");
    expect(existsSync(shop.inProject("νέο αρχείο.txt"))).toBe(false);
    at.type("y");
    await at.sees("succeeded");
    await at.sees(/tokens|tok/);
    await pause(300);
    at.save(`${columns}-3-receipt`);
    expect(existsSync(shop.inProject("νέο αρχείο.txt"))).toBe(true);
    expect(at.text).toContain("το αρχείο");
    for (const line of at.screen.lines) expect(width(line)).toBeLessThanOrEqual(columns);
    at.type("/quit", KEY.enter);
    expect(await givenBack(at)).toBe(0);
    at.save(`${columns}-4-after`);
    expect(at.text).toContain("tui --session");
  });

  it("does not change a file after a no, and shows before what would change", async () => {
    await shop.scene([writes("νέο.txt", "ένα\nδύο\n"), says(text("Τότε το αφήνω."))]);
    const at = start();
    await at.sees("no run yet");
    at.type("Πρόσθεσε μια γραμμή", KEY.enter);
    await asks(at);
    at.save("no-question");
    expect(at.text).toContain("2 + δύο");
    at.type("n");
    await at.sees("Τότε το αφήνω.");
    await at.sees("you said no: write νέο.txt");
    at.save("no-after");
    expect(existsSync(shop.inProject("νέο.txt"))).toBe(false);
  });

  it("opens and closes the lines of a changed file", async () => {
    await shop.scene([writes("νέο.txt", "ένα\nδύο\n"), says(text("Έτοιμο."))]);
    const at = start();
    await at.sees("no run yet");
    at.type("/mode accept-edits", KEY.enter);
    await at.sees("the mode of the next task is accept-edits");
    at.type("Πρόσθεσε μια γραμμή", KEY.enter);
    await at.sees("succeeded");
    expect(at.text).toContain("▸ νέο.txt");
    at.type(KEY.ctrlO);
    await at.sees("2 + δύο");
    at.save("changes-open");
    at.type(KEY.ctrlO);
    await at.seesNot("2 + δύο");
  });

  it("reads words that came while it worked, and begins the next task after it", async () => {
    await shop.scene([
      bash("sleep 3; touch έτοιμο"),
      says(text("Πιο σύντομα, εντάξει.")),
      says(text("Και το δεύτερο έγινε.")),
    ]);
    const at = start();
    await at.sees("no run yet");
    at.type("Κάνε κάτι αργό", KEY.enter);
    await asks(at);
    at.type("y");
    await at.seesNot("look closer");
    at.type("πιο σύντομα", KEY.enter);
    await at.sees(/after this step:.*πιο σύντομα/);
    at.type("μετά κάνε κι αυτό");
    await pause(200);
    at.type(KEY.tab);
    await at.sees(/after this task:.*μετά κάνε κι αυτό/);
    at.save("waiting");
    await at.sees("Πιο σύντομα, εντάξει.");
    await at.sees("Και το δεύτερο έγινε.");
    await at.sees(/πιο σύντομα \(while it worked\)/);
    await at.seesNot("after this");
    at.save("waiting-after");
  });

  it("stops with Esc, keeps the record, and the same key leaves only when it is asked for again", async () => {
    await shop.scene([bash("sleep 20; touch late"), says(text("Δεν φτάνω εδώ."))]);
    const at = start();
    await at.sees("no run yet");
    at.type("Κάνε κάτι πολύ αργό", KEY.enter);
    await asks(at);
    at.type("y");
    await at.seesNot("look closer");
    await pause(300);
    at.type(KEY.esc);
    await at.sees("cancelled");
    at.save("stopped");
    expect(existsSync(shop.inProject("late"))).toBe(false);
    // As long as its record is written the task is still there, and the key would leave at once.
    await at.seesNot("stopping");
    at.type(KEY.ctrlC);
    await at.sees("Ctrl-C again leaves");
    at.type(KEY.ctrlC);
    expect(await givenBack(at)).toBe(0);
  });

  it("sends a long pasted text as a whole, and gives one back that is too long for a message", async () => {
    await shop.scene([says(text("Το διάβασα."))]);
    const lines = (count: number) =>
      Array.from({ length: count }, (_, at) => `γραμμή ${at} του κειμένου`).join("\n");
    const at = start();
    await at.sees("Enter sends");
    at.pastes(lines(40_000));
    await at.sees("+40000 lines");
    at.type(KEY.enter);
    await at.sees("the goal is too long. Put the text into a file of the project");
    await at.sees("γραμμή 39999");
    at.type(KEY.ctrlC);
    await at.seesNot("γραμμή 39999");
    at.pastes(lines(2_000));
    await at.sees("+2000 lines");
    at.type(KEY.enter);
    await at.sees("Το διάβασα.");
    await at.sees("γραμμή 1999 του κειμένου");
  });

  it("takes no pasted text and no early key for an answer", async () => {
    await shop.scene([bash("touch x"), says(text("Όπως είπες."))]);
    const at = start();
    await at.sees("no run yet");
    // The keys after Enter come before the question can be there.
    at.type("Φτιάξε το x", KEY.enter, "y");
    await at.sees("May this happen once?");
    at.type("y");
    await pause(1_500);
    at.pastes("y\nyes\n");
    await pause(500);
    at.type(KEY.enter);
    await pause(500);
    at.save("paste");
    expect(existsSync(shop.inProject("x"))).toBe(false);
    expect(at.text).toContain("May this happen once?");
  });

  it("stays whole when the window gets another size in the middle", async () => {
    await shop.scene([bash("touch x"), says(text("Έτοιμο."))]);
    const at = start({ columns: 120, rows: 40 });
    await at.sees("no run yet");
    at.type("Φτιάξε το x", KEY.enter);
    await asks(at);
    for (const [columns, rows] of [
      [40, 20],
      [60, 30],
      [80, 24],
    ] as const) {
      at.resize(columns, rows);
      await pause(400);
      at.save(`resized-${columns}`);
      expect(at.text).toMatch(/command\s+touch x/);
      expect(at.text).toContain("y yes · n no");
      for (const line of at.screen.lines) expect(width(line)).toBeLessThanOrEqual(columns);
    }
    at.type("y");
    await at.sees("succeeded");
  });

  it("works on in the background when the window is left", async () => {
    await shop.scene([bash("sleep 1; touch x"), says(text("Έτοιμο."))]);
    const at = start();
    await at.sees("no run yet");
    at.type("/background on", KEY.enter);
    await at.sees(/background · replay/);
    at.type("Φτιάξε το x", KEY.enter);
    await asks(at);
    expect(at.text).toContain("it goes on without you");
    at.save("background");
    at.type("y");
    await at.seesNot("look closer");
    at.type(KEY.ctrlD);
    expect(await givenBack(at)).toBe(0);
    expect(at.text).toContain(`the run goes on without this screen: ${BRAND.command} watch`);
    const again = start();
    await again.sees(/✓ succeeded.*ago/, 60_000);
    again.save("first-screen-with-result");
    expect(existsSync(shop.inProject("x"))).toBe(true);
  });
});

describe("words that wait for after the task", () => {
  it("are not lost when the window is left: it says that they wait, and they stand there again", async () => {
    await shop.scene([bash("sleep 1; touch x"), says(text("Έτοιμο."))]);
    const at = start();
    await at.sees("no run yet");
    at.type("/background on", KEY.enter);
    await at.sees(/background · replay/);
    at.type("Φτιάξε το x", KEY.enter);
    await asks(at);
    at.type("y");
    await at.seesNot("look closer");
    at.type("μετά κάνε κι αυτό");
    await pause(200);
    at.type(KEY.tab, KEY.ctrlD);
    expect(await givenBack(at)).toBe(0);
    expect(at.text).toContain("one message waits in this conversation");
    const named = /tui --session (\S+)/u.exec(at.text)?.[1] ?? "";
    const again = start({ words: ["tui", "--session", named] });
    await again.sees(/after this task:.*μετά κάνε κι αυτό/);
  });
});

describe("whatever ends it", () => {
  /** A task whose command runs. */
  async function atWork(given: Given = {}): Promise<Terminal> {
    await shop.scene([bash("sleep 20; touch late"), says(text("Δεν φτάνω εδώ."))]);
    const at = start(given);
    await at.sees("no run yet");
    at.type("Κάνε κάτι πολύ αργό", KEY.enter);
    await asks(at);
    at.type("y");
    await at.seesNot("look closer");
    await pause(300);
    return at;
  }
  const lastRun = async () => {
    const { runs } = await shop.at.system.call("run.list", { limit: 1 });
    return runs[0]?.state;
  };

  it("SIGTERM: the terminal comes back and the run has its record", async () => {
    const at = await atWork();
    at.signal("SIGTERM");
    expect(await givenBack(at)).toBe(130);
    at.save("sigterm");
    expect(await lastRun()).toBe("cancelled");
  });

  it("SIGKILL: the next one finds the run and its question, and goes on with it", async () => {
    await shop.scene([bash("touch x"), says(text("It was not done."))]);
    const killed = start();
    await killed.sees("no run yet");
    killed.type("Make the file x", KEY.enter);
    await asks(killed);
    // As long as the first one lives, nobody else gets its run.
    const beside = start({ columns: 80 });
    await beside.sees(/1 run has not ended: Make the file x/);
    beside.type("/resume", KEY.enter);
    await beside.sees(/somebody works on this run already. Follow it with: \/watch/);
    killed.signal("SIGKILL");
    await killed.ended;
    const at = start({ columns: 80 });
    await at.sees(/1 question waits for you.*1 run has not ended: Make the file x/);
    at.save("killed");
    // For some seconds the kernel thinks that the program is only slow. How many of them the start has taken depends on the computer.
    const [closed, tooEarly] = [
      "an old question is closed with a no",
      "somebody works on this run",
    ];
    for (let tries = 1; tries <= 20 && !at.text.includes(closed); tries += 1) {
      at.type("/resume", KEY.enter);
      await at.sees(new RegExp(`${closed}|(?:${tooEarly}.*){${tries}}`));
      if (!at.text.includes(closed)) await pause(1_000);
    }
    await at.sees(closed);
    await at.sees("It was not done.");
    await at.sees("succeeded");
    at.save("killed-resumed");
    // The time of a run counts from its beginning, whoever goes on with it.
    expect(at.text).toMatch(/turn 2 of 60 · (?:[6-9]|\d\d)(?:\.\d)? s of 45 min/);
    expect(existsSync(shop.inProject("x"))).toBe(false);
  });

  it("a closed window: the program ends and the run has its record", async () => {
    const at = await atWork();
    at.hangup();
    expect(await at.ended).toMatchObject({ code: 130, wasOpen: false });
    expect(await lastRun()).toBe("cancelled");
  });

  it.each([
    [IN_DRAWING, "the drawing is broken"],
    [ELSEWHERE, "something else is broken"],
  ])(
    "an error in the program itself (%s): the terminal comes back and says it",
    async (word, why) => {
      const preload = resolve(import.meta.dirname, "support/breaking.ts");
      const at = await atWork({ env: { NODE_OPTIONS: `--import ${preload}` } });
      // It is drawn among the messages that wait.
      at.type(word, KEY.enter);
      expect(await givenBack(at)).toBe(1);
      expect(at.text).toContain(why);
      expect(await lastRun()).toBe("cancelled");
    },
  );
});

it("refuses a project that is no folder before it takes the terminal", async () => {
  await shop.scene([says(text("–"))]);
  const at = start({ words: ["tui", "--project", "/nowhere"] });
  expect(await givenBack(at)).toBe(2);
  expect(at.text).toContain("/nowhere is no folder");
  expect(at.screen.raw).not.toContain("\u001b[");
});

describe("how it looks to those who want it otherwise", () => {
  it("has no color with NO_COLOR, no picture with --no-banner, and nothing moves with REDUCED_MOTION", async () => {
    await shop.scene([says(text("–"))]);
    const at = start({
      words: ["--no-banner"],
      env: { NO_COLOR: "1", REDUCED_MOTION: "1" },
    });
    await at.sees("no run yet");
    at.save("no-banner");
    expect(at.text).not.toMatch(/[▀▄█]/);
    await pause(500);
    const { raw } = at.screen;
    await pause(1_500);
    expect(at.screen.raw).toBe(raw);
    // biome-ignore lint/suspicious/noControlCharactersInRegex: the escape sign begins each color
    const looks = [...raw.matchAll(/\u001b\[([\d;]*)m/g)].map(([, code]) => code);
    // Only the place of the cursor is marked.
    expect(looks.filter((code) => !["", "0", "7", "27"].includes(code ?? ""))).toEqual([]);
  });

  it("goes line by line with --plain, from the goal over a question to the result", async () => {
    await shop.scene([bash("touch 'νέο.txt'"), says(text("Έγινε το αρχείο."))]);
    const at = start({ words: ["--plain"] });
    await at.hears("last: no run yet");
    at.type("Φτιάξε το\n");
    await at.hears("command: touch 'νέο.txt'");
    await pause(1_000);
    at.type("yes\n");
    await at.hears("result: succeeded");
    await pause(300);
    at.save("plain");
    expect(existsSync(shop.inProject("νέο.txt"))).toBe(true);
    // biome-ignore lint/suspicious/noControlCharactersInRegex: no sequence of any kind
    expect(at.screen.raw).not.toMatch(/\u001b/);
    at.type(KEY.ctrlD);
    expect(await givenBack(at)).toBe(0);
  });

  it("takes half a line that was typed before a question for no answer, also with --plain", async () => {
    await shop.scene([bash("touch x"), says(text("Όπως είπες."))]);
    const at = start({ words: ["tui", "--plain"] });
    await at.hears("last: no run yet");
    at.type("Φτιάξε το x\n", "ye");
    await at.hears("command: touch x");
    await at.hears("not sent, because a question came: ye");
    await pause(1_000);
    at.type("s\n");
    await pause(500);
    expect(existsSync(shop.inProject("x"))).toBe(false);
    at.type("no\n");
    await at.hears("Όπως είπες.");
    at.type(KEY.ctrlC);
    await at.hears("Ctrl-C again leaves");
    at.type(KEY.ctrlC);
    await at.ended;
  });

  it("offers what to do when no model is there, and starts nothing", async () => {
    await shop.scene([says(text("–"))]);
    shop.models({ default: null, providers: [] });
    const newest = async () =>
      (await shop.at.system.call("run.list", { limit: 1 })).runs[0]?.run_id;
    const before = await newest();
    const at = start();
    await at.sees("/models find");
    at.save("no-model");
    await at.sees("demo --offline");
    await at.sees("not started");
    at.type("Κάνε κάτι", KEY.enter);
    await at.sees("nothing has begun");
    await at.sees("Κάνε κάτι");
    expect(await newest()).toBe(before);
  });
});

describe("the way back to a conversation, at the end", () => {
  /** A task that ends at once, so that there is a conversation to go on with. */
  async function talked(given: Given = {}): Promise<Terminal> {
    await shop.scene([says(text("Έτοιμο."))]);
    const at = start(given);
    await at.sees("no run yet");
    at.type("Πες κάτι", KEY.enter);
    await at.sees("Έτοιμο.");
    await pause(300);
    return at;
  }

  it("says how to go on after Ctrl-D, with the name of the conversation", async () => {
    const at = await talked();
    at.type("/name Το σχέδιο", KEY.enter);
    // The line that is typed has the name too, and that is before it is given.
    await at.sees("this conversation is called Το σχέδιο");
    at.type(KEY.ctrlD);
    expect(await givenBack(at)).toBe(0);
    expect(at.text).toContain('tui --session "Το σχέδιο"');
  });

  it("says how to go on after a crash of the interface too", async () => {
    // As the crash tests above: a task that works, and a word that breaks the drawing while it waits.
    await shop.scene([bash("sleep 20; touch late"), says(text("Δεν φτάνω εδώ."))]);
    const preload = resolve(import.meta.dirname, "support/breaking.ts");
    const at = start({ env: { NODE_OPTIONS: `--import ${preload}` } });
    await at.sees("no run yet");
    at.type("Κάνε κάτι πολύ αργό", KEY.enter);
    await asks(at);
    at.type("y");
    await at.seesNot("look closer");
    await pause(300);
    at.type(IN_DRAWING, KEY.enter);
    expect(await givenBack(at)).toBe(1);
    expect(at.text).toContain("tui --session");
  });

  it("says nothing of it when no conversation has begun", async () => {
    await shop.scene([says(text("–"))]);
    const at = start();
    await at.sees("no run yet");
    at.type("/quit", KEY.enter);
    expect(await givenBack(at)).toBe(0);
    expect(at.text).not.toContain("tui --session");
  });
});
