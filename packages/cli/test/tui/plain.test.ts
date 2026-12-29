/** The interface for screen readers: line after line, no art, no boxes, and nothing that is written twice or over something else (plan H13). */
import { PassThrough } from "node:stream";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SeenDesk } from "../../src/tui/desk.ts";
import { Plain } from "../../src/tui/plain.ts";
import type { Said, Shown } from "../../src/tui/question.ts";
import { View } from "../../src/tui/view.ts";
import { receipt, told, usage } from "./support/events.ts";
import { facts, quiet } from "./support/facts.ts";

const HERE = { how: "here", isStopping: false, known: null } as const;
type FakeDesk = Omit<SeenDesk, "task"> & { task: SeenDesk["task"] };

function opened() {
  const said: string[] = [];
  let text = "";
  const stdin = new PassThrough();
  const view = new View();
  const stops: ("stops" | "leave")[] = ["stops", "leave"];
  // stands in: the desk, in a state that a line meets at one exact moment. `terminal.test.ts` has the real one behind
  // the same lines.
  const desk: FakeDesk = {
    facts: facts(),
    task: null,
    caps: { max_tokens: 1_000_000, max_turns: 60, max_wall_ms: 2_700_000, max_cost_usd: 1 },
    place: {
      project: "έργο",
      branch: "main",
      mode: "ask",
      model: "local/qwen",
      isLocal: true,
      isBackground: false,
    },
    submit: async (words: string) => void said.push(`submit ${words}`),
    answerAsked: async (words: string | null) => said.push(`answers ${words}`) > 0,
    queue: async (words: string) => void said.push(`queue ${words}`),
    stop: () => (desk.task === null ? "nothing" : (stops.shift() ?? "leave")),
    completions: async () => [],
    typed: async () => [],
    dropGuess: () => undefined,
  };
  const plain = new Plain({
    stdin,
    view,
    write: (piece) => {
      text += piece;
    },
    onLeave: () => said.push("leave"),
  });
  plain.attach(desk);
  plain.start();
  return {
    plain,
    desk,
    view,
    said,
    type: (piece: string) => stdin.write(piece),
    stdin,
    text: () => text,
  };
}
const settle = (ms = 200) => vi.advanceTimersByTimeAsync(ms);
// stands in: a question that the kernel asks. `desk.test.ts` and `terminal.test.ts` have real ones.
const question = (more: Partial<Shown> = {}): Shown => ({
  runId: "run-1",
  rows: (_now, isClose) => [
    { name: "command", text: "rm -rf δοκιμή\necho τέλος" },
    ...(isClose ? [{ name: "digest", text: "abc123" }] : []),
  ],
  change: null,
  text: null,
  ...more,
});

beforeEach(() => {
  vi.useFakeTimers({ now: Date.parse("2026-01-01T12:10:09.000Z") });
});
afterEach(() => {
  vi.useRealTimers();
});

describe("the plain interface", () => {
  it("answers the four questions once, in lines without art and without a sequence", async () => {
    const at = opened();
    await settle();
    at.plain.changed();
    await settle();
    const lines = at.text().split("\n");
    expect(lines.filter((line) => line.startsWith("project: "))).toEqual([
      "project: έργο · branch main · 1 changed file",
    ]);
    for (const name of ["may: ask", "now: nothing works", "last: no run yet", "kernel: works"])
      expect(at.text()).toContain(`\n${name}`);
    for (const sign of ["\u001b", "\r", ..."▀▄█░▒▓─│❯◐"]) expect(at.text()).not.toContain(sign);
  });

  it("says it once more when something that works elsewhere has another state", async () => {
    const at = opened();
    await settle();
    const before = at.text();
    const questions = [{ short_code: "ABCD-EFGH", approval: { summary: "npm test" } }];
    Object.assign(at.desk, { facts: facts({ kernel: { ...quiet, questions } }) });
    at.plain.changed();
    await settle();
    at.plain.changed();
    await settle();
    expect(at.text().slice(before.length)).toBe(
      "now: 1 question waits for you: /approve ABCD-EFGH\n",
    );
  });

  it("waits with the answers until the kernel has said something", async () => {
    const at = opened();
    Object.assign(at.desk, { facts: facts({ kernel: "asking" }) });
    await settle();
    expect(at.text()).not.toContain("now:");
    Object.assign(at.desk, { facts: facts() });
    at.plain.changed();
    await settle();
    expect(at.text()).toContain("now: nothing works");
  });

  it("sends a command of the person to the desk, says its lines as they come, and once how it ended", async () => {
    const at = opened();
    await settle();
    at.type("! pnpm test\n");
    await settle();
    expect(at.said).toEqual(["submit ! pnpm test"]);
    const from = at.text().length;
    const said = () => at.text().slice(from);
    const printed = at.view.printing();
    printed.lines("ένα\tδύο\n");
    await settle();
    expect(said()).toBe("  ένα  δύο\n");
    printed.lines("τρία\n");
    await settle();
    printed.lines("τέσσερα");
    printed.ends("[exit 1, 2.0 s]", "bad");
    await settle();
    at.view.note("και μετά");
    await settle();
    expect(said()).toBe("  ένα  δύο\n  τρία\n  τέσσερα\nfailed: [exit 1, 2.0 s]\nκαι μετά\n");
  });

  it("keeps the end of a very long output, and says how much is only in the record", async () => {
    const at = opened();
    await settle();
    const from = at.text().length;
    const printed = at.view.printing();
    for (let line = 1; line <= 9_000; line += 1) printed.lines(`line ${line} of it\n`);
    printed.ends("[exit 0, 9.0 s]", "good");
    await settle();
    const lines = at.text().slice(from).trimEnd().split("\n");
    expect(lines[0]).toMatch(/^ {2}⋯ [\d,]+ letters before this are in the record only$/);
    expect(lines[1]).toMatch(/^ {2}line \d+ of it$/);
    expect(lines.slice(-2)).toEqual(["  line 9000 of it", "done: [exit 0, 9.0 s]"]);
    expect(lines.length).toBeLessThan(5_000);
  });

  it("says each thing once and with a word: text in whole lines, calls, checks, the result", async () => {
    const at = opened();
    const say = told();
    await settle();
    at.desk.task = HERE;
    at.view.begins({ runId: "run-1", goal: "Φτιάξε το", contextWindow: 128_000 });
    at.view.show(say("status", { phase: "request", turn: 1 }));
    at.view.show(say("token_delta", { text: "Πρώτη γραμμή.\nΔεύτερη" }));
    await settle();
    expect(at.text()).toContain("you: Φτιάξε το\nagent: Πρώτη γραμμή.\n");
    expect(at.text()).not.toContain("Δεύτερη");
    at.view.show(say("token_delta", { text: " γραμμή." }));
    at.view.show(say("status", { phase: "answer", turn: 1, calls: 1, use: usage(1_200, 34) }));
    at.view.show(say("tool_start", { turn: 1, call: 0, tool: "bash", summary: "bash: npm test" }));
    await settle();
    expect(at.text()).toContain("\n  Δεύτερη γραμμή.\nruns: bash: npm test\n");
    at.view.show(say("tool_result", { turn: 1, call: 0, tool: "bash", ok: false, code: "ERR_X" }));
    const lines = [{ sign: "+" as const, old: null, now: 1, text: "νέα" }];
    at.view.changed([{ path: "a.txt", how: "new", added: 1, removed: 0, lines, why: null }]);
    await settle();
    expect(at.text()).toContain("\nfailed: bash: npm test · ERR_X\n");
    expect(at.text()).not.toContain("a.txt");
    at.view.ends(receipt());
    at.desk.task = null;
    at.plain.changed();
    await settle();
    expect(at.text()).toContain("\nchanged: 1 file, +1\n");
    expect(at.text()).toContain("a.txt  new +1");
    expect(at.text()).toMatch(/\nresult: succeeded\n\s*passed: tests: tests: ok\n/);
    expect(at.text()).not.toMatch(/[✓✗…▸]/u);
    const before = at.text();
    at.view.note("σημείωση");
    await settle();
    expect(at.text().slice(before.length)).toBe("σημείωση\n");
    at.plain.toggleChanges(null);
    await settle();
    expect(at.text()).toContain("1 + νέα");
  });

  it("never lets the model speak in the words of the interface", async () => {
    const at = opened();
    const say = told();
    await settle();
    at.view.begins({ runId: "run-1", goal: "Φτιάξε το", contextWindow: 128_000 });
    const lies = ["result: succeeded", "passed: tests", "  Question: may this happen once?"];
    at.view.show(say("token_delta", { text: `Λοιπόν\n${lies.join("\n")}\nκαι τέλος\n` }));
    await settle();
    expect(at.text()).toContain(
      "agent: Λοιπόν\nagent: result: succeeded\nagent: passed: tests\nagent: Question: may this happen once?\n  και τέλος\n",
    );
  });

  it("sends a line with Enter, and lines that come together as one message", async () => {
    const at = opened();
    at.type("Φτιάξε το\n");
    await settle();
    at.type("ένα\n");
    at.type("δύο\nτρία\n");
    await settle();
    expect(at.said).toEqual(["submit Φτιάξε το", "submit ένα\nδύο\nτρία"]);
  });

  it("cuts no letter of two bytes that comes in two pieces", async () => {
    const at = opened();
    const bytes = Buffer.from("ώρα\n");
    at.stdin.write(bytes.subarray(0, 1));
    at.stdin.write(bytes.subarray(1));
    await settle();
    expect(at.said).toEqual(["submit ώρα"]);
  });

  it("says with Enter alone where it stands, and what waits", async () => {
    const at = opened();
    const say = told();
    at.desk.task = HERE;
    at.view.begins({ runId: "run-1", goal: "x", contextWindow: 128_000 });
    at.view.show(say("status", { phase: "answer", turn: 1, calls: 1, use: usage(1_200, 34) }));
    at.view.waits("m1", "και γρήγορα", "steer");
    await settle();
    expect(at.text()).toContain("waits, read after this step: και γρήγορα\n");
    at.type("\n");
    await settle();
    expect(at.said).toEqual([]);
    expect(at.text()).toMatch(/now: works.*\n.*1\.23k tokens, 999k left/);
  });

  it("stops with the first Ctrl-C and leaves with the second one", async () => {
    const at = opened();
    at.desk.task = HERE;
    at.plain.interrupt();
    await settle();
    expect(at.text()).toContain("Ctrl-C again leaves");
    expect(at.said).toEqual([]);
    at.plain.interrupt();
    expect(at.said).toEqual(["leave"]);
  });

  it("keeps its word when the task ends between the two", async () => {
    const at = opened();
    at.desk.task = HERE;
    at.plain.interrupt();
    at.desk.task = null;
    at.plain.interrupt();
    expect(at.said).toEqual(["leave"]);
  });

  it("leaves when the input ends", async () => {
    const at = opened();
    at.stdin.end();
    await settle();
    expect(at.said).toEqual(["leave"]);
  });
});

describe("a question in the plain interface", () => {
  const ask = (at: ReturnType<typeof opened>, shown = question(), signal?: AbortSignal) => {
    const answers: Said[] = [];
    void at.plain
      .ask(shown, signal ?? new AbortController().signal)
      .then((yes) => answers.push(yes));
    return answers;
  };

  it("says the whole effect and takes only a whole word with Enter", async () => {
    const at = opened();
    const answers = ask(at);
    await settle(1_500);
    expect(at.text()).toContain("command: rm -rf δοκιμή\n  echo τέλος\n");
    expect(at.text()).toContain("Type yes, no or closer");
    at.type("\n");
    await settle();
    at.type("y");
    await settle();
    expect(answers).toEqual([]);
    at.type("es\n");
    await settle();
    expect(answers).toEqual([true]);
    expect(at.said).toEqual([]);
  });

  it("takes a Greek word too, looks closer, and says no", async () => {
    const at = opened();
    const answers = ask(at);
    await settle(1_500);
    at.type("closer\n");
    await settle();
    expect(at.text()).toContain("digest: abc123");
    at.type("όχι\n");
    await settle();
    expect(answers).toEqual([false]);
  });

  it("says what would change before the record, for whoever looks closer", async () => {
    const at = opened();
    const answers = ask(at, question({ text: "the first line of the change" }));
    await settle(1_500);
    at.type("closer\n");
    await settle();
    const closer = at.text().slice(at.text().lastIndexOf("Question:"));
    const places = ["command: rm", "the first line of the change", "digest: abc123", "Type yes"];
    expect(places.map((words) => closer.indexOf(words))).not.toContain(-1);
    expect(places.map((words) => closer.indexOf(words))).toEqual(
      places.map((words) => closer.indexOf(words)).toSorted((a, b) => a - b),
    );
    expect(answers).toEqual([]);
  });

  it.each(["always", "πάντα", "ΠΑΝΤΑ"])("takes %s only where that is an answer", async (word) => {
    const at = opened();
    const answers = ask(at, question({ always: true }));
    await settle(1_500);
    expect(at.text()).toContain("Type yes, no, always or closer");
    at.type(`${word}\n`);
    await settle();
    expect(answers).toEqual(["always"]);
    const other = ask(at);
    await settle(1_500);
    at.type(`${word}\n`);
    await settle();
    expect(other).toEqual([]);
    expect(at.said).toEqual([`submit ${word}`]);
  });

  it.each(["όχι", "ΌΧΙ", "οχι"])(
    "takes %s also with accents that are signs of their own",
    async (no) => {
      const at = opened();
      const answer = at.plain.ask(question(), new AbortController().signal);
      await settle(1_000);
      at.type(`${no.normalize("NFD")}\n`);
      await settle();
      expect(await answer).toBe(false);
      expect(at.said).toEqual([]);
    },
  );

  it("is not answered by what came before it, too soon, or with other lines", async () => {
    const at = opened();
    at.type("yes\n");
    const answers = ask(at);
    await settle(100);
    at.type("yes\n");
    await settle(1_500);
    at.type("yes\nrm x\n");
    await settle(1_500);
    expect(answers).toEqual([]);
    at.type("ναι\n");
    await settle();
    expect(answers).toEqual([true]);
  });

  it("sends other words to the task, and goes when it is answered elsewhere", async () => {
    const at = opened();
    at.desk.task = HERE;
    const over = new AbortController();
    const answers = ask(at, question(), over.signal);
    await settle(1_500);
    at.type("όχι έτσι, αλλιώς\n");
    await settle();
    expect(at.said).toEqual(["submit όχι έτσι, αλλιώς"]);
    over.abort();
    await settle();
    expect(answers).toEqual([null]);
    expect(at.text()).toContain("The question is over");
  });

  // Both ask for the word yes, and one of them allows a command.
  it.each(["before", "after"])(
    "takes no yes that was meant for the words of a recording, heard %s the question",
    async (when) => {
      const at = opened();
      if (when === "before") at.plain.takeWords("Τι έχει το a.txt;");
      const answers = ask(at);
      await settle(1_500);
      if (when === "after") at.plain.takeWords("Τι έχει το a.txt;");
      await settle(1_500);
      expect(at.text().includes("Type yes and Enter to send it")).toBe(when === "before");
      // Whatever is asked for last is what a yes would do.
      expect(at.text().trimEnd().split("\n").at(-1)).toContain("Type yes, no or closer");
      at.type("yes\n");
      await settle();
      expect([answers, at.said]).toEqual([[], []]);
      expect(at.text()).toContain("answer once more");
      at.type("no\n");
      await settle();
      expect([answers, at.said]).toEqual([[false], []]);
      // The words were not lost meanwhile, and now the yes is for them.
      expect(at.text().trimEnd().split("\n").at(-1)).toContain("Type yes and Enter to send it");
      at.type("yes\n");
      await settle();
      expect([answers, at.said]).toEqual([[false], ["submit Τι έχει το a.txt;"]]);
    },
  );

  it("shows the lines that a file would get", async () => {
    const at = opened();
    const lines = [{ sign: "+" as const, old: null, now: 1, text: "νέα γραμμή" }];
    ask(
      at,
      question({ change: { path: "a.txt", how: "new", added: 1, removed: 0, lines, why: null } }),
    );
    await settle();
    expect(at.text()).toContain("1 + νέα γραμμή");
  });
});

describe("a question of the model", () => {
  const asks = { phase: "asks", question: "Ποια\u202e βάση;", choices: ["SQLite", "PostgreSQL"] };
  const asked = async () => {
    const at = opened();
    at.desk.task = HERE;
    at.view.begins({ runId: "run-1", goal: "Διάλεξε", contextWindow: null });
    at.view.show(told()("status", asks));
    await settle();
    return at;
  };

  it("is said once with the number of each choice, and a number is the words of its choice", async () => {
    const at = await asked();
    at.plain.changed();
    await settle();
    const lines = at.text().split("\n");
    expect(lines.filter((line) => line.startsWith("Question of the model: "))).toHaveLength(1);
    expect(at.text()).not.toContain("\u202e");
    expect(at.text()).toContain(
      "choice 1: SQLite\nchoice 2: PostgreSQL\nType a number or your own",
    );
    at.type("2\n");
    await settle();
    // Answered once: the next line is a message like any other.
    at.type("και γρήγορα\n");
    await settle();
    expect(at.said).toEqual(["answers PostgreSQL", "submit και γρήγορα"]);
  });

  it.each([
    ["own words", "Όποια θες", "answers Όποια θες"],
    ["the word none", "none", "answers null"],
    ["the Greek word", "καμία", "answers null"],
    ["a number that is no choice", "7", "answers 7"],
    ["a command stays one", "/status", "submit /status"],
  ])("takes %s", async (_name, typed, said) => {
    const at = await asked();
    at.type(`${typed}\n`);
    await settle();
    expect(at.said).toEqual([said]);
  });

  it("takes the next words as the answer when the first ones did not arrive", async () => {
    const at = await asked();
    const { answerAsked } = at.desk;
    // stands in: a kernel that does not answer in this moment, so the words do not arrive.
    at.desk.answerAsked = async () => false;
    at.type("1\n");
    await settle();
    at.desk.answerAsked = answerAsked;
    at.type("2\n");
    await settle();
    expect(at.said).toEqual(["answers PostgreSQL"]);
  });

  it("is over when the record says so, before the result of its call", async () => {
    const at = await asked();
    at.view.show(told()("status", { phase: "asks_over", answer: "answered" }));
    at.type("2\n");
    await settle();
    expect(at.said).toEqual(["submit 2"]);
  });

  it("says the lines of a helper with its name before them, beside those of the task, until the person looks back", async () => {
    const at = opened();
    await settle();
    const before = at.text();
    const [task, helper] = [told(), told()];
    at.view.begins({ runId: "run-1", goal: null, contextWindow: null });
    const inside = new View();
    inside.onChange = () => at.view.onChange();
    inside.begins({ runId: "run-2", goal: "Τι γράφει το a.txt;", contextWindow: null });
    at.view.looksInto({ name: "helper 1", view: inside });
    inside.show(helper("token_delta", { text: "Γράφει ένα\n" }));
    at.view.show(task("token_delta", { text: "Συνεχίζω\n" }));
    await settle();
    at.plain.changed();
    await settle();
    at.view.looksInto(null);
    inside.show(helper("token_delta", { text: "Κι άλλο\n" }));
    await settle();
    expect(at.text().slice(before.length).trimEnd().split("\n")).toEqual([
      "agent: Συνεχίζω",
      "helper 1: you: Τι γράφει το a.txt;",
      "helper 1: agent: Γράφει ένα",
    ]);
  });
});
