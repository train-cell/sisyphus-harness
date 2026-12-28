/**
 * `/guess`: what the person may want to say next, in grey in the empty line, and Tab takes it (f-more §4). The desk, the kernel and the runs are
 * real, the model is played. Every guess is one request, so nothing happens before the person has asked for them.
 */
import { rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { closeReplays, says, text } from "../../../runtime/test/support/replay.ts";
import { hasEnded } from "../../src/runs.ts";
import { guessIn } from "../../src/tui/guess.ts";
import { readTerminalSettings, TERMINAL_FILE } from "../../src/tui/settings.ts";
import { Thinking } from "../support/two-models.ts";
import { Workshop, writes } from "../support/workshop.ts";
import { Opened, until } from "./support/desk.ts";
import { Terminal } from "./support/pty.ts";
import { ask, closeScreens, HERE, opened, settle, startClock } from "./support/screen.ts";
import { KEY } from "./support/virtual.ts";

describe("the words of a guess", () => {
  it("are one short line, and nothing that would do something by itself", () => {
    expect(guessIn("Τρέξε τα τεστ")).toBe("Τρέξε τα τεστ");
    expect(guessIn('\n  "Run the tests."  \nBecause …')).toBe("Run the tests.");
    expect(guessIn("a\u001b[2Jb\u202ec")).not.toMatch(/\p{C}/u);
    for (const none of [
      "",
      " \n ",
      "-",
      "—",
      "/yolo",
      "\u202e/yolo",
      "! rm -rf x",
      "@secrets.txt",
      "read @secrets.txt",
      "x".repeat(201),
    ])
      expect([none, guessIn(none)]).toEqual([none, null]);
  });
});

describe("/guess", () => {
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
  const fresh = async (guesses = true) => {
    const one = new Opened(shop, { takesGuess: true });
    open.push(one);
    await one.desk.open();
    one.view.guesses = guesses;
    return one;
  };
  const ended = (one: Opened, count: number) =>
    until(() => one.desk.task === null && one.of("receipt").length === count);

  it("asks nobody before the person wants it, and /guess says what it costs and remembers it", async () => {
    const { player } = await shop.scene([
      says(text("Έγινε.")),
      says(text("Και το άλλο.")),
      says(text("Τρέξε τα τεστ")),
    ]);
    const one = await fresh(false);
    await one.desk.submit("Κάνε το ένα");
    await ended(one, 1);
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect([player.requests.length, one.view.guess]).toEqual([1, null]);
    await one.desk.submit("/guess");
    expect(one.view.guesses).toBe(true);
    expect(one.lines.join("\n")).toContain("one request more after each task");
    expect((await readTerminalSettings(shop.at.home)).guess).toBe(true);
    await one.desk.submit("Κάνε το άλλο");
    await until(() => one.view.guess !== null);
    expect(one.view.guess).toBe("Τρέξε τα τεστ");
    await one.desk.submit("/guess off");
    expect([one.view.guesses, one.view.guess]).toEqual([false, null]);
    expect((await readTerminalSettings(shop.at.home)).guess).toBe(false);
  });

  it("reads the conversation without a tool, leaves nothing in it, and its cost is counted", async () => {
    const { player } = await shop.scene([
      says(text("Έγινε.")),
      says(text("Τρέξε τα τεστ")),
      says(text("Πράσινα.")),
    ]);
    const one = await fresh();
    await one.desk.submit("Κάνε το ένα");
    await until(() => one.view.guess !== null);
    const { request } = player.requests[1] ?? {};
    expect(request?.tools).toEqual([]);
    expect(request?.messages.map((message) => message.text).join("\n")).toContain("Έγινε.");
    const before = one.lines.length;
    await one.desk.submit("Κάνε το δύο");
    expect(one.view.guess).toBeNull();
    await ended(one, 2);
    const said = player.requests[2]?.request.messages.map((message) => message.text).join("\n");
    expect(said).toContain("Κάνε το ένα");
    expect(said).not.toContain("Τρέξε τα τεστ");
    expect(one.lines.slice(0, before).join("\n")).not.toContain("Τρέξε τα τεστ");
    const { sessions } = (await shop.cli(["sessions", "--json"])).json() as { sessions: unknown[] };
    expect(JSON.stringify(sessions)).not.toContain("Τρέξε τα τεστ");
    const { runs } = await shop.at.system.call("run.list", { limit: 10 });
    expect(runs.length).toBeGreaterThanOrEqual(3);
  });

  it("the next task does not wait for one that is still thought about, and neither does whoever leaves", async () => {
    const time = new Thinking();
    const { player } = await shop.scene(
      [
        says(text("Έγινε.")),
        says(text("Αργή ιδέα", 60_000)),
        says(text("Δύο.")),
        says(text("Αργή ιδέα", 60_000)),
      ],
      { sleep: time.sleep },
    );
    const one = await fresh();
    await one.desk.submit("Κάνε το ένα");
    await until(() => player.requests.length === 2);
    // Esc is for a task. Nobody sees a guess before it is there.
    expect(one.desk.stop()).toBe("nothing");
    await one.desk.submit("Κάνε το δύο");
    await until(() => player.requests.length === 4);
    expect([one.of("receipt").length, one.view.guess]).toEqual([2, null]);
    one.desk.dropGuess();
    const begun = Date.now();
    await one.desk.close(5_000);
    expect(Date.now() - begun).toBeLessThan(4_000);
    // The run of the guess has come to its end in the record: nobody finds it open later.
    const { runs } = await shop.at.system.call("run.list", { limit: 4 });
    expect(runs.filter((run) => !hasEnded(run))).toEqual([]);
    expect(one.view.guess).toBeNull();
  });

  it("a conversation that is left takes its guess along", async () => {
    await shop.scene([says(text("Έγινε.")), says(text("Τρέξε τα τεστ"))]);
    const one = await fresh();
    await one.desk.submit("Κάνε το ένα");
    await until(() => one.view.guess !== null);
    await one.desk.submit("/new");
    expect(one.view.guess).toBeNull();
  });

  it("the whole program shows it, sends what Tab has taken, and /reload turns it off", async () => {
    writeFileSync(join(shop.at.home, TERMINAL_FILE), '{"guess":true,"banner":false}');
    const { player } = await shop.scene([
      says(text("Έγινε.")),
      says(text("Τρέξε τα τεστ")),
      says(text("Όλα πράσινα.")),
      says(text("Κάνε commit")),
      says(text("Τέλος.")),
    ]);
    const terminal = new Terminal(shop);
    try {
      await terminal.sees("no run yet");
      terminal.type("Κάνε το ένα", KEY.enter);
      await terminal.sees("Τρέξε τα τεστ · Tab takes it");
      terminal.type(KEY.tab);
      await terminal.seesNot("Tab takes it");
      terminal.type(KEY.enter);
      await terminal.sees("Όλα πράσινα.");
      await terminal.sees("Κάνε commit · Tab takes it");
      writeFileSync(join(shop.at.home, TERMINAL_FILE), '{"guess":false,"banner":false}');
      terminal.type("/reload", KEY.enter);
      await terminal.sees("guess: true → false");
      terminal.type("Κλείσε", KEY.enter);
      await terminal.sees("Τέλος.");
      await new Promise((resolve) => setTimeout(resolve, 700));
      const words = player.requests.map(({ request }) =>
        request.messages.map((one) => one.text).join("\n"),
      );
      expect(words).toHaveLength(5);
      expect(words[2]).toContain("Τρέξε τα τεστ");
    } finally {
      await terminal.close();
      rmSync(join(shop.at.home, TERMINAL_FILE), { force: true });
    }
  });

  it("nobody pays for one where no line can show it", async () => {
    const { player } = await shop.scene([says(text("Έγινε.")), says(text("Τρέξε τα τεστ"))]);
    const one = new Opened(shop);
    open.push(one);
    await one.desk.open();
    one.view.guesses = true;
    await one.desk.submit("Κάνε το ένα");
    await new Promise((resolve) => setTimeout(resolve, 500));
    expect(player.requests).toHaveLength(1);
  });

  it("comes after no task that did not end well", async () => {
    // The model has no second answer, so the task fails.
    const { player } = await shop.scene([writes("b.txt", "x\n")]);
    const one = await fresh();
    const task = one.desk.submit("Γράψε το");
    await until(() => one.question !== null);
    one.answers(true);
    await task;
    const asked = player.requests.length;
    await new Promise((resolve) => setTimeout(resolve, 500));
    expect([player.requests.length, one.view.guess]).toEqual([asked, null]);
  });
});

describe("a guess on the screen", () => {
  beforeEach(startClock);
  afterEach(closeScreens);
  const guessed = async (words = "Τρέξε τα τεστ") => {
    const at = await opened();
    // stands in: the desk, which takes the words away. The tests above have the real one, and the last one of them the whole program.
    at.desk.dropGuess = () => {
      if (at.view.guess !== null) at.said.push("guess: dropped");
      at.view.guess = null;
    };
    at.view.guess = words;
    at.screen.changed();
    await settle();
    return at;
  };

  it("stands in the empty line, Tab takes it, and Enter alone sends nothing", async () => {
    const at = await guessed();
    expect(at.terminal.screen.text).toMatch(/Τρέξε τα τεστ.*Tab/u);
    at.terminal.type(KEY.tab);
    await settle();
    expect(at.said).toEqual(["guess: dropped"]);
    expect(at.terminal.screen.text).not.toContain("Tab takes");
    at.terminal.types(" ξανά");
    at.terminal.type(KEY.enter);
    await settle();
    expect(at.said).toEqual(["guess: dropped", "submit Τρέξε τα τεστ ξανά"]);
    const other = await guessed();
    other.terminal.type(KEY.enter);
    await settle();
    expect(other.said).toEqual(["guess: dropped"]);
  });

  it("goes with the first other key, and is never shown beside words, a task or a question", async () => {
    const at = await guessed();
    at.terminal.types("α");
    await settle();
    expect(at.said).toEqual(["guess: dropped"]);
    expect(at.terminal.screen.text).not.toContain("Τρέξε");
    const working = await guessed();
    working.desk.task = HERE;
    working.screen.changed();
    await settle();
    expect(working.terminal.screen.text).not.toContain("Τρέξε");
    const asked = await guessed();
    ask(asked);
    await settle(2_000);
    expect(asked.terminal.screen.text).not.toContain("Τρέξε");
  });

  it("is cut to the width of the terminal", async () => {
    const at = await opened(40, 24);
    at.view.guess = "Γράψε ένα τεστ για κάθε αρχείο που άλλαξε σήμερα στο project";
    at.screen.changed();
    await settle();
    expect(at.terminal.screen.text).toContain("Γράψε ένα τεστ");
    // It says itself that there is more of it.
    expect(at.terminal.screen.text).toMatch(/Γράψε ένα τεστ.*(…|\.\.\.)/u);
    for (const line of at.terminal.screen.text.split("\n"))
      expect([...line].length).toBeLessThanOrEqual(40);
  });
});
