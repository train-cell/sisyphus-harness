/** The parts of the page that need no browser: the reducer of the events, the text of others, the stream and the words. */
import type { RunEvent, StreamMessage } from "@harness/bff/wire";
import { expect, test } from "@playwright/test";
import { leftOf } from "../src/run/left.ts";
import { NOTHING, reduce, type Timeline } from "../src/run/timeline.ts";
import { exposed, exposedInText, exposedName, firstLines, partsOf, plain } from "../src/ui/text.ts";
import { el } from "../src/words/el.ts";
import { en } from "../src/words/en.ts";

type Told = readonly [type: string, payload: object];
/** Events in their order, the first with the number after `after`. */
const events = (told: readonly Told[], after = 0): StreamMessage[] =>
  told.map(([event_type, payload], at) => ({
    type: "event",
    event: {
      run_id: "run-1",
      run_seq: after + at + 1,
      ts_utc: new Date(1_800_000_000_000 + (after + at) * 100).toISOString(),
      event_type,
      payload,
    } as unknown as RunEvent,
  }));
const read = (...told: readonly Told[]): Timeline => reduce(NOTHING, events(told));
const says = (text: string): Told => ["token_delta", { text }];
const status = (phase: string, more: object = {}): Told => ["status", { phase, ...more }];
const kinds = ({ items }: Timeline) => items.map(({ kind }) => kind);

const RUN: readonly Told[] = [
  status("setup"),
  status("started"),
  status("request", { turn: 1 }),
  says("Θα κοιτάξω "),
  says("το αρχείο."),
  status("answer", { turn: 1, message: ["evidence://a"], use: { tokens: 12, cost: 0 } }),
  ["tool_start", { turn: 1, call: 0, tool: "bash", summary: "bash: ls" }],
  ["tool_start", { turn: 1, call: 1, tool: "read", summary: "read a.txt" }],
  ["tool_result", { turn: 1, call: 1, tool: "read", ok: true, message: ["evidence://b"] }],
  ["tool_result", { turn: 1, call: 0, tool: "bash", ok: false, code: "ERR_X" }],
  ["approval_needed", { approval_id: "apr-1", summary: "Run in demo: shell: ls" }],
  ["approval_needed", { summary: "write b.txt" }],
  status("verifying", { state: "verifying" }),
  status("check", { check_id: "tests", outcome: "failed", detail: "exit 1", required: true }),
  status("repair", { round: 1 }),
  status("verifying", { state: "verifying" }),
  status("check", { check_id: "tests", outcome: "passed", detail: "exit 0", required: true }),
  ["done", { terminal_state: "succeeded" }],
];

test.describe("the reducer", () => {
  test("gives the same timeline however the events are cut into batches", () => {
    const whole = read(...RUN);
    for (const size of [1, 2, 5, 7]) {
      let step = NOTHING;
      const all = events(RUN);
      for (let at = 0; at < all.length; at += size) step = reduce(step, all.slice(at, at + size));
      expect(step).toEqual(whole);
    }
    // What was given once and comes again changes nothing.
    expect(reduce(whole, events(RUN))).toEqual(whole);
  });

  test("knows whether money can run out: a model of this computer has a price only when somebody has written it down", () => {
    // stands in: the numbers of the language that the page is in. They need a browser, and here only what is said counts.
    const format = { money: (usd: number) => `$${usd.toFixed(2)}` } as never;
    const left = (...setup: readonly object[]) => {
      const { spent, model } = read(...setup.map((said) => status("setup", said)));
      const run = { contract: { caps: { max_cost_usd: 2 } } } as never;
      return leftOf(run, { spent, model }, 0, en, format);
    };
    expect(left({ is_local: true, has_price: false })).toBe("no price");
    expect(left({ is_local: true, has_price: true })).toContain("$2.00");
    expect(left({ is_local: false, has_price: true })).toContain("$2.00");
    // The record of an older program says only where the model is.
    expect(left({ is_local: true })).toBe("no price");
    expect(left({ is_local: false })).toContain("$2.00");
  });

  test("puts words, calls, questions and checks into their order", () => {
    const { items, checks, end, doing, spent } = read(...RUN);
    expect(items.map(({ kind }) => kind)).toEqual(
      "text call call asked asked check remark check".split(" "),
    );
    expect(items[0]).toMatchObject({ text: "Θα κοιτάξω το αρχείο.", isOpen: false });
    expect(items[1]).toMatchObject({
      summary: "bash: ls",
      state: "failed",
      code: "ERR_X",
      ms: 300,
    });
    expect(items[2]).toMatchObject({ state: "done", answer: "evidence://b", ms: 100 });
    expect(items.slice(3, 5)).toMatchObject([{ approval: "apr-1" }, { approval: null }]);
    expect(checks.map(({ outcome }) => outcome)).toEqual(["passed"]);
    expect([end, doing.what, spent.turns, spent.tokens]).toEqual(["succeeded", "nothing", 1, 12]);
  });

  test("leaves every entry that stays the same as the same object", () => {
    const before = read(...RUN.slice(0, 8));
    const after = reduce(before, events(RUN.slice(8, 9), 8));
    expect(after.items[0]).toBe(before.items[0]);
    expect(after.items[2]).not.toBe(before.items[2]);
    expect(before.items[2]).toMatchObject({ state: "running" });
  });

  test("throws words away that come once more, and never shows them twice", () => {
    const again = read(
      says("μισή απάντ"),
      status("retry", { reason: "stream_cut", drop_text: true }),
      says("ολόκληρη"),
    );
    expect(again.items).toMatchObject([
      { kind: "remark", remark: "retry", detail: "stream cut" },
      { kind: "text", text: "ολόκληρη" },
    ]);
    const resumed = read(
      ["tool_start", { turn: 1, call: 0, tool: "bash", summary: "bash: make" }],
      status("resumed", { state: "running" }),
    );
    expect(resumed.items).toMatchObject([
      { kind: "call", state: "unknown" },
      { remark: "resumed" },
    ]);
  });

  test("keeps a question of the model open until the record says that it is over, whatever calls end", () => {
    const asks = (question: string) => status("asks", { question, choices: ["α", "β"] });
    const result: Told = ["tool_result", { turn: 1, call: 0, tool: "ask", ok: true }];
    const first = [asks("πρώτη"), status("asks_over", { answer: "answered" })];
    const isOpen = ({ items }: Timeline) =>
      items.flatMap((item) => (item.kind === "asks" ? [item.isOpen] : []));
    // The result of the first call can come after the second question has begun.
    expect(isOpen(read(...first, asks("δεύτερη"), result))).toEqual([false, true]);
    const whole = read(
      ...first,
      asks("δεύτερη"),
      result,
      status("asks_over", { answer: "nobody" }),
    );
    expect([isOpen(whole), whole.doing.what]).toEqual([[false, false], "works"]);
  });

  test("loads an answer from the record when its words are not kept any more", () => {
    const gone: Told = ["token_delta", { pruned: true }];
    const answer = status("answer", { message: ["evidence://whole"] });
    for (const told of [
      [gone, gone, answer],
      [says("α"), gone, answer],
      [gone, says("β"), answer],
    ])
      expect(read(...told).items).toMatchObject([
        { kind: "text", text: "", answer: "evidence://whole" },
      ]);
  });

  test("names a gap, and what was open before it", () => {
    const run = { last_seq: 40 } as never;
    const before = read(
      ["tool_start", { turn: 1, call: 0, tool: "bash", summary: "bash: ls" }],
      says("α"),
    );
    const { items, cursor } = reduce(before, [
      { type: "reset", why: "overflow", cursor: 40, run },
      { type: "reset", why: "overflow", cursor: 40, run },
      ...events([says("late")], 4),
      ...events([says("next")], 40),
    ]);
    expect(items).toMatchObject([
      { kind: "call", state: "unknown" },
      { kind: "text", isOpen: false },
      { kind: "gap", why: "overflow", to: 40 },
      { kind: "text", text: "next" },
    ]);
    expect(cursor).toBe(41);
  });

  test("says when the files and the record have to be looked at again", () => {
    const looks = read(
      ["tool_start", { turn: 1, call: 0, tool: "read", summary: "read a" }],
      ["tool_result", { turn: 1, call: 0, tool: "read", ok: true }],
    );
    expect([looks.files, looks.record]).toEqual([0, 0]);
    const asks = reduce(
      looks,
      events([["approval_needed", { approval_id: "a", summary: "s" }]], 2),
    );
    expect([asks.files, asks.record]).toEqual([0, 3]);
    // Whatever comes after a question means that somebody has answered it.
    const goesOn = reduce(asks, events([["tool_start", { turn: 1, call: 1, tool: "bash" }]], 3));
    expect(goesOn.record).toBe(4);
    const wrote = reduce(
      goesOn,
      events([["tool_result", { turn: 1, call: 1, tool: "bash", ok: true }]], 4),
    );
    expect(wrote.files).toBe(5);
  });

  test("lives with events that nobody expected", () => {
    const odd = read(
      ["status", {}],
      ["status", { phase: "input", role: "steer", message: ["evidence://n"] }],
      ["status", { phase: "input", role: "steer", delivers: "m-1", message: ["evidence://m"] }],
      ["tool_result", { turn: 9, call: 9, tool: "write", ok: false, code: "ERR_DENIED" }],
      ["tool_result", {}],
      ["later_kind", { a: 1 }],
      ["error", { message: "\u001b[31mκόκκινο" }],
    );
    expect(kinds(odd)).toEqual("person call call remark remark".split(" "));
    expect(odd.items[1]).toMatchObject({ summary: null, state: "failed", code: "ERR_DENIED" });
    expect(odd.items[4]).toMatchObject({ remark: "error", detail: "κόκκινο" });
    expect(odd.end).toBe("failed");
  });
});

test.describe("what a hook has refused", () => {
  test("is told to the person, with the reason", () => {
    const { items } = read(
      status("prompt_refused", { reason: "όχι κωδικοί\u001b[2K", delivers: "m-1" }),
      // A note of the harness, which nobody has written and nobody misses.
      status("prompt_refused", { reason: "όχι σημειώσεις" }),
      status("run_refused", { reason: "όχι σήμερα" }),
    );
    expect(items).toMatchObject([
      { kind: "remark", remark: "message_refused", detail: "όχι κωδικοί" },
      { kind: "remark", remark: "run_refused", detail: "όχι σήμερα" },
    ]);
    for (const { remarks } of [el, en]) {
      expect(remarks.message_refused).toContain("hook");
      expect(remarks.run_refused).toContain("hook");
    }
  });
});

test.describe("text of others", () => {
  test("loses what a terminal would obey and what nobody would see", () => {
    const text =
      "\u001b[1;31mκόκκινο\u001b[0m \u001b]0;title\u0007\u001b]8;;https://evil.example\u001b\\εδώ\u001b]8;;\u001b\\";
    expect(plain(text)).toBe("κόκκινο εδώ");
    expect(plain("a\u202eb\u200bc\u0000d\re\r\nf\u009b2Jg")).toBe("abcd\ne\nfg");
    // An order without an end does not swallow the rest of the text.
    expect(plain("\u001b]0;all of this stays")).toContain("all of this stays");
    expect(plain("καλημέρα\tκόσμε\n")).toBe("καλημέρα\tκόσμε\n");
  });

  test("has nothing left out where somebody decides by it", () => {
    expect(exposed("rm\u200b -rf \u202eτέλος\u001b[2K")).toBe(
      "rm⟨U+200B⟩ -rf ⟨U+202E⟩τέλος⟨U+001B⟩[2K",
    );
    expect(exposed("echo 'γεια'\n\tls")).toBe("echo 'γεια'\n\tls");
    // Signs that no program takes for a space or for nothing, and that look like it.
    expect(exposed("./check\u200d.sh ma\u200din\u3164 \u2800\u00a0--force")).toBe(
      "./check⟨U+200D⟩.sh ma⟨U+200D⟩in⟨U+3164⟩ ⟨U+2800⟩⟨U+00A0⟩--force",
    );
    // In a file they can belong to the text.
    expect(exposedInText("👨‍👩‍👧 می‌خواهم ❤️ ma\u200din")).toBe("👨‍👩‍👧 می‌خواهم ❤️ ma⟨U+200D⟩in");
    // In a name a line break would look like a space, and so like another file.
    expect(exposedName("a\nb\tc.txt")).toBe("a⟨U+000A⟩b⟨U+0009⟩c.txt");
  });

  test("becomes a link only where that is safe", () => {
    const links = (text: string) =>
      partsOf(text).flatMap((part) =>
        typeof part === "string" ? [] : [[part.text, part.href, part.host]],
      );
    expect(links("Δες https://example.com/α?b=1, ή (http://example.org).")).toEqual([
      ["https://example.com/α?b=1", "https://example.com/%CE%B1?b=1", null],
      ["http://example.org", "http://example.org/", null],
    ]);
    // Letters that only look like others: the page says where it really goes.
    expect(links("https://аррӏе.com/x")).toEqual([
      [
        "https://аррӏе.com/x",
        expect.stringMatching(/^https:\/\/xn--/),
        expect.stringMatching(/^xn--/),
      ],
    ]);
    const never = [
      "javascript:alert(1)",
      "data:text/html,x",
      "file:///etc/passwd",
      ["https://example.com", "evil.example/"].join("@"),
      ["https://user", "word", "example.com/"].join(":").replace(/:(?=e)/, "@"),
      "http://localhost:3000/",
      "http://127.0.0.1:7420/api/v1/runs",
      "http://2130706433/",
      "http://0x7f.1/",
      "http://[::1]/",
      "http://10.0.0.1/",
      "http://172.20.0.1/",
      "http://192.168.1.1/admin",
      "http://169.254.169.254/latest",
      "http://100.64.0.1/",
      "http://router/",
      "http://nas.local/",
      `https://example.com/${"x".repeat(3_000)}`,
    ];
    for (const text of never) expect([text, links(text)]).toEqual([text, []]);
    const whole = "α https://example.com β http://localhost/ γ";
    expect(
      partsOf(whole)
        .map((part) => (typeof part === "string" ? part : part.text))
        .join(""),
    ).toBe(whole);
  });

  test("is folded after so many lines, and says how many are left", () => {
    expect(firstLines("α\nβ\nγ", 2)).toEqual({ shown: "α\nβ", left: 1 });
    expect(firstLines("α\nβ", 2)).toEqual({ shown: "α\nβ", left: 0 });
  });
});

test.describe("the words", () => {
  test("are there in both languages, each with something in it", () => {
    const leaves = (value: unknown, path = ""): string[] =>
      typeof value === "object" && value !== null
        ? Object.entries(value).flatMap(([name, one]) => leaves(one, `${path}.${name}`))
        : [`${path} ${typeof value} ${value === "" ? "empty" : ""}`];
    // The sentences of the harness are English already.
    const { sayings, ...checks } = el.checks;
    expect(Object.values(sayings).join("")).toMatch(/^[^a-z]+$/i);
    expect(leaves({ ...el, checks: { ...checks, sayings: {} } })).toEqual(leaves(en));
    const greek = JSON.stringify(el);
    expect(greek).toMatch(/[άέήίόύώ]/);
    for (const [name, word] of Object.entries(el.states))
      expect([name, word]).toEqual([name, expect.stringMatching(/[Α-Ωα-ω]/)]);
    expect([en.activity.fresh(1), el.activity.fresh(1), el.activity.fresh(2)]).toEqual([
      "1 new entry",
      "1 νέα καταχώριση",
      "2 νέες καταχωρίσεις",
    ]);
    expect([el.start.proven(1, 1), el.start.proven(1, 3), el.start.proven(2, 3)]).toEqual([
      "Πέρασε ο έλεγχος που ζητήθηκε",
      "Πέρασε 1 από 3 ελέγχους",
      "Πέρασαν 2 από 3 ελέγχους",
    ]);
  });
});
