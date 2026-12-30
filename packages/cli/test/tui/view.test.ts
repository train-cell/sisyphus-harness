/** What a surface knows of a run, from its events alone (plan H12, H13). */
import { BRAND } from "@harness/protocol";
import { describe, expect, it } from "vitest";
import { FAILED_WITHOUT } from "../../../tools/src/index.ts";
import { type Block, View } from "../../src/tui/view.ts";
import { receipt, told, usage } from "./support/events.ts";

const short = (view: View) => view.blocks.map(brief);
function brief(block: Block): string {
  switch (block.kind) {
    case "person":
      return `${block.how}: ${block.text}`;
    case "text":
      return `text: ${block.text}`;
    case "call":
      return `${block.state} ${block.tool}: ${block.summary}${block.code === null ? "" : ` ${block.code}`}`;
    case "check":
      return `check ${block.name} ${block.outcome}`;
    case "receipt":
      return `receipt ${block.receipt.terminal_state}`;
    case "changes":
      return `changes: ${block.files.map(({ path }) => path).join(", ")}`;
    default:
      return `${block.kind}: ${block.text}`;
  }
}

function begun(): View {
  const view = new View(() => 0);
  view.begins({ runId: "run-1", goal: "φτιάξε το", contextWindow: 10_000 });
  return view;
}

describe("the view of a run", () => {
  it("puts pieces of text together, and a new answer below the old one", () => {
    const [view, ev] = [begun(), told()];
    view.show(ev("status", { phase: "request", turn: 1 }));
    for (const text of ["Κα", "λη", "μέρα\u001b[2J"]) view.show(ev("token_delta", { text }));
    view.show(ev("status", { phase: "answer", turn: 1, calls: 0, use: usage(100, 5) }));
    view.show(ev("token_delta", { text: "more" }));
    expect(short(view)).toEqual(["goal: φτιάξε το", "text: Καλημέρα[2J", "text: more"]);
  });

  it("takes the text of an attempt away that begins again, and says why", () => {
    const [view, ev] = [begun(), told()];
    view.show(ev("token_delta", { text: "half an ans" }));
    const use = usage(50, 2);
    const retry = { phase: "retry", turn: 1, reason: "connection_lost", wait_ms: 1500 };
    view.show(ev("status", { ...retry, drop_text: true, use }));
    expect(short(view)[1]).toMatch(/^note: .*connection lost.*1\.5 s/);
    expect(short(view)).toHaveLength(2);
    // What the attempt has used counts all the same.
    expect(view.spent.tokens).toBe(52);
  });

  it("counts what a question of the program has used, and says that the run waits for it", () => {
    const [view, ev] = [begun(), told()];
    view.show(ev("status", { phase: "aside_asked", turn: 2 }));
    expect(view.activity).toContain("summary of the conversation");
    view.show(ev("status", { phase: "aside", turn: 2, use: usage(50, 2) }));
    expect(view.spent.tokens).toBe(52);
    expect(short(view)).toHaveLength(1);
    const later = begun();
    later.hasUsed(ev("status", { phase: "aside", turn: 2, use: usage(50, 2) }) as never);
    expect(later.spent.tokens).toBe(52);
  });

  it("follows each call from its beginning to its end, also side by side", () => {
    const [view, ev] = [begun(), told()];
    const start = (call: number, tool: string, summary: string) =>
      ev("tool_start", { turn: 1, call, call_id: `c${call}`, tool, summary, tool_class: "read" });
    view.show(start(0, "read", "read a.txt"));
    view.show(start(1, "read", "read b.txt"));
    expect(view.activity).toContain("read b.txt");
    view.show(ev("tool_result", { turn: 1, call: 1, call_id: "c1", tool: "read", ok: true }));
    view.show(
      ev("tool_result", {
        turn: 1,
        call: 0,
        call_id: "c0",
        tool: "read",
        ok: false,
        code: "ERR_X",
      }),
    );
    expect(short(view).slice(1)).toEqual([
      "failed read: read a.txt ERR_X",
      "done read: read b.txt",
    ]);
  });

  it("knows what the last look at each check has found, and forgets it with the next run", () => {
    const [view, ev] = [begun(), told()];
    const check = (outcome: string) =>
      view.show(ev("status", { phase: "check", check_id: "goal-file-1", outcome, detail: "x" }));
    check("failed");
    check("passed");
    expect([...view.checked]).toEqual([["goal-file-1", { outcome: "passed", detail: "x" }]]);
    // The next task can have a check of the same name, and nobody has looked at that one.
    view.begins({ runId: "run-2", goal: "και το άλλο", contextWindow: null });
    expect(view.checked.size).toBe(0);
  });

  it("does not say that a call still runs when nobody knows it any more", () => {
    const [view, ev] = [begun(), told()];
    view.show(ev("tool_start", { turn: 1, call: 0, tool: "bash", summary: "bash: sleep 9" }));
    view.ends(null);
    expect(short(view)[1]).toContain("unknown bash: bash: sleep 9");
  });

  it("shows a call that was refused before it began", () => {
    const [view, ev] = [begun(), told()];
    const refused = { turn: 1, call: 0, call_id: "c", tool: "bash", ok: false, code: "ERR_DENIED" };
    view.show(ev("tool_result", refused));
    expect(short(view)[1]).toBe("failed bash: bash, not begun ERR_DENIED");
  });

  it("says below a call why it failed, when only the person can change that", () => {
    const [view, ev] = [begun(), told()];
    const call = { turn: 1, call: 0, call_id: "c", tool: "tool_search" };
    view.show(ev("tool_start", { ...call, summary: "tool_search call container_run" }));
    const why = "Docker is not running.\u001b[2J Start Docker.";
    view.show(ev("tool_result", { ...call, ok: false, code: "ERR_SANDBOX_UNAVAILABLE", why }));
    expect(short(view).slice(1)).toEqual([
      "failed tool_search: tool_search call container_run ERR_SANDBOX_UNAVAILABLE",
      "note: Docker is not running.[2J Start Docker.",
    ]);
  });

  it("says in the language of the person that a command which failed had no network", () => {
    const ev = told();
    const call = { turn: 1, call: 0, call_id: "c", tool: "bash" };
    const why = FAILED_WITHOUT.known;
    for (const [language, words] of [
      ["en", why],
      [
        "el",
        "εδώ μια εντολή δεν έχει δίκτυο, ούτε μετά από ναι. Στο δικό σου τερματικό τίποτα δεν την κρατά, γι' αυτό διάβασέ την πρώτα",
      ],
    ] as const) {
      const view = new View(Date.now, language);
      view.show(ev("tool_start", { ...call, summary: "bash: npm install" }));
      view.show(ev("tool_result", { ...call, ok: false, code: "ERR_EXIT_CODE", why }));
      expect(short(view).at(-1)).toBe(`note: ${words}`);
    }
  });

  it("shows calls from inside of a call below it", () => {
    const [view, ev] = [begun(), told()];
    view.show(
      ev("tool_start", { turn: 1, call: 0, call_id: "c", tool: "code", summary: "a script" }),
    );
    const inside = { turn: 1, parent: "c", inside: 1, tool: "write" };
    view.show(ev("status", { phase: "inside_call", ...inside, summary: "write a.txt" }));
    view.show(ev("status", { phase: "inside_result", ...inside, ok: true, ms: 12 }));
    const [, , nested] = view.blocks;
    expect(nested).toMatchObject({ kind: "call", isInside: true, state: "done", ms: 12 });
  });

  it("says how far a long call is, before its name, until the call ends", () => {
    const [view, ev] = [begun(), told()];
    const call = { turn: 1, call: "c", tool: "mcp__demo__far" };
    view.show(ev("tool_start", { ...call, summary: "demo: far {}" }));
    const far = (said: object) => {
      view.show(ev("status", { phase: "call_progress", ...said }));
      return view.activity;
    };
    expect(far({ ...call, done: 4, of: 10, text: "reads" })).toBe("40 %, reads · demo: far {}");
    // More than all of it, and a share that would be rounded up to all of it.
    expect(far({ ...call, done: 12, of: 10 })).toBe("100 % · demo: far {}");
    expect(far({ ...call, done: 999, of: 1_000 })).toBe("99 % · demo: far {}");
    const inside = { turn: 1, parent: "c", inside: 1, tool: "mcp__demo__add" };
    expect(far({ ...inside, done: 17.04 })).toBe("17 so far · mcp__demo__add");
    expect(far({ ...call, done: "much" })).toBe("17 so far · mcp__demo__add");
    expect(view.blocks).toHaveLength(2);
    view.show(ev("tool_result", { ...call, ok: true }));
    expect(view.activity).toBe("works");
  });

  it("counts what is used and what the last request had in its context", () => {
    const [view, ev] = [begun(), told()];
    view.show(ev("status", { phase: "request", turn: 1 }));
    view.show(ev("status", { phase: "answer", turn: 1, calls: 1, use: usage(1_000, 200) }));
    view.show(ev("status", { phase: "request", turn: 2 }));
    const second = usage(1_500, 100, { input_cached_tokens: 900, cost_usd: 0.02 });
    view.show(ev("status", { phase: "answer", turn: 2, calls: 0, use: second }));
    expect(view.spent).toMatchObject({ turns: 2, tokens: 2_800, cost: 0.02, isCostKnown: true });
    expect(view.context).toEqual({ used: 2_500, window: 10_000 });
    // As many servers of this computer say it: the whole, and not how much of it came from the cache.
    const whole = usage(3_000, 100, { input_uncached_tokens: null, input_cached_tokens: null });
    view.show(ev("status", { phase: "answer", turn: 3, calls: 0, use: whole }));
    expect(view.context).toEqual({ used: 3_100, window: 10_000 });
    // Where a server says nothing, the tokens are only an estimate of ours, and the last fact stays.
    const guess = { ...usage(9_000, 100), usage: null };
    view.show(ev("status", { phase: "answer", turn: 4, calls: 0, use: guess }));
    expect(view.context).toEqual({ used: 3_100, window: 10_000 });
    // An answer of nothing counts nothing: the last fact stays, and an empty memory is not shown for it.
    view.show(ev("status", { phase: "answer", turn: 5, calls: 0, use: usage(0, 0) }));
    expect(view.context).toEqual({ used: 3_100, window: 10_000 });
  });

  it("puts a page that the person opens above the answer that is being written, which stays in one piece", () => {
    const [view, ev] = [begun(), told()];
    view.show(ev("token_delta", { text: "Η μισή " }));
    view.page("context", "αριθμοί");
    view.show(ev("token_delta", { text: "απάντηση" }));
    const last = view.blocks.slice(-2).map((block) => ("text" in block ? block.text : block.kind));
    expect(last).toEqual(["αριθμοί", "Η μισή απάντηση"]);
  });

  it("does not call a cost known that nobody has told", () => {
    const [view, ev] = [begun(), told()];
    const use = usage(10, 1, { cost_usd: null, cost_source: "provider_usage" });
    view.show(ev("status", { phase: "answer", turn: 1, calls: 0, use }));
    expect(view.spent.isCostKnown).toBe(false);
  });

  it("knows that tokens are a guess as soon as one answer came without a count", () => {
    const [view, ev] = [begun(), told()];
    const answer = (use: ReturnType<typeof usage>) =>
      view.show(ev("status", { phase: "answer", turn: 1, calls: 0, use }));
    answer(usage(10, 1));
    expect(view.spent.isCounted).toBe(true);
    answer(usage(10, 1, { input_uncached_tokens: null, output_tokens: null }));
    answer(usage(10, 1));
    expect(view.spent).toMatchObject({ tokens: 33, isCounted: false });
  });

  it("says what the run does now", () => {
    const [view, ev] = [begun(), told()];
    const seen = [view.activity];
    const look = (event: Parameters<View["show"]>[0]) => {
      view.show(event);
      seen.push(view.activity);
    };
    look(ev("status", { phase: "request", turn: 1 }));
    look(ev("token_delta", { text: "a" }));
    look(ev("tool_start", { turn: 1, call: 0, call_id: "c", tool: "bash", summary: "ls" }));
    look(ev("tool_result", { turn: 1, call: 0, call_id: "c", tool: "bash", ok: true }));
    look(ev("status", { phase: "verifying" }));
    look(ev("done", { terminal_state: "succeeded" }));
    expect(seen).toEqual(["begins", "waits for the model", "writes", "ls", "works", "checks", ""]);
  });

  it("puts a steering message where the run has read it", () => {
    const [view, ev] = [begun(), told()];
    view.waits("m1", "όχι έτσι", "steer");
    expect(view.waiting).toEqual([{ id: "m1", text: "όχι έτσι", kind: "steer" }]);
    view.show(ev("status", { phase: "input", turn: 2, role: "steer", delivers: "m1" }));
    expect(view.waiting).toEqual([]);
    expect(short(view)[1]).toBe("steer: όχι έτσι");
  });

  it("says until when a run waits for the limit of its provider, and nothing of a failure", () => {
    const [view, ev] = [begun(), told()];
    const until = new Date(2026, 11, 28, 17, 30).toISOString();
    const waits = { phase: "retry", turn: 1, reason: "provider_rate_limit", status: 429 };
    view.show(ev("status", { ...waits, wait_ms: 3 * 3_600_000, until }));
    expect(short(view).slice(1)).toEqual([
      "note: the provider takes nothing more until 2026-12-28 17:30 (3 h 0 min). The run waits.",
    ]);
    expect(view.activity).toBe("waits for the limit of the provider");
  });

  it.each([
    [
      "en",
      'your key "work" is at a limit of the provider until 2026-12-28 17:30. "own" goes on',
      'your key "own" is at a limit of the provider, and it does not say until when. "third" goes on',
      `your key "third" is not there (${BRAND.command} key status third). "work" goes on`,
      `your key "third" is not there (${BRAND.command} key status third). "work" goes on. the provider takes nothing more until 2026-12-28 17:30 (1 h 0 min). The run waits.`,
      'the provider refuses (HTTP 401), with your key "third": no',
    ],
    [
      "el",
      'το κλειδί σου "work" έφτασε σε όριο του παρόχου ως 2026-12-28 17:30. Συνεχίζει το "own"',
      'το κλειδί σου "own" έφτασε σε όριο του παρόχου, χωρίς να λέει ως πότε. Συνεχίζει το "third"',
      `το κλειδί σου "third" δεν υπάρχει (${BRAND.command} key status third). Συνεχίζει το "work"`,
      expect.stringMatching(
        /^το κλειδί σου "third" δεν υπάρχει .*Συνεχίζει το "work"\. .*2026-12-28 17:30.*Η εκτέλεση περιμένει\.$/,
      ),
      'ο πάροχος αρνείται (HTTP 401), με το κλειδί σου "third": no',
    ],
  ] as const)(
    "names the keys of a provider in %s: which one is at a limit, which one goes on, and which one is not taken",
    (language, ...said) => {
      const view = new View(() => 0, language);
      const ev = told();
      const retry = { phase: "retry", turn: 1, status: 429, wait_ms: 0 };
      const rests_until = new Date(2026, 11, 28, 17, 30).toISOString();
      const limit = { reason: "provider_rate_limit", instead_of: "work", key: "own", rests_until };
      view.show(ev("status", { ...retry, ...limit }));
      const spent = { reason: "provider_quota", instead_of: "own", key: "third" };
      view.show(ev("status", { ...retry, ...spent }));
      const gone = { reason: "provider_not_allowed", instead_of: "third", key: "work" };
      view.show(ev("status", { ...retry, ...gone, status: null }));
      const later = { wait_ms: 3_600_000, until: rests_until };
      view.show(ev("status", { ...retry, ...gone, ...later, status: null }));
      const refused = { phase: "refused", turn: 1, reason: "provider_refused", status: 401 };
      view.show(ev("status", { ...refused, said: "no", key: "third" }));
      expect(short(view).map((line) => line.replace(/^note: /, ""))).toEqual(said);
    },
  );

  it("says that a hook has refused a message, and does not go on showing it as waiting", () => {
    const [view, ev] = [begun(), told()];
    view.waits("m1", "ο κωδικός είναι 1234", "steer");
    view.show(ev("status", { phase: "prompt_refused", reason: "όχι κωδικοί", delivers: "m1" }));
    expect(view.waiting).toEqual([]);
    expect(short(view).slice(1)).toEqual([
      "steer: ο κωδικός είναι 1234",
      "note: a hook has refused this message: όχι κωδικοί",
    ]);
    // What the harness itself wanted to say to the model was no message of the person.
    view.show(ev("status", { phase: "prompt_refused", reason: "όχι σημειώσεις" }));
    expect(short(view)).toHaveLength(3);
  });

  it("shows checks, repairs and the receipt, and no check twice", () => {
    const [view, ev] = [begun(), told()];
    const check = (outcome: string) =>
      ev("status", { phase: "check", check_id: "tests", outcome, detail: "x", required: true });
    view.show(check("failed"));
    view.show(ev("status", { phase: "repair", round: 1 }));
    view.show(check("passed"));
    view.show(ev("done", { terminal_state: "succeeded" }));
    view.ends(receipt());
    expect(short(view).slice(1)).toEqual([
      "check tests failed",
      "note: a check has failed, so the model gets another try (1)",
      "receipt succeeded",
    ]);
    expect(view.isWorking).toBe(false);
  });

  it("keeps one list of changed files, which never cuts a text into two", () => {
    const [view, ev] = [begun(), told()];
    const file = (path: string) =>
      ({ path, how: "changed", added: 1, removed: 0, lines: [], why: null }) as const;
    view.show(ev("token_delta", { text: "one " }));
    view.changed([file("a.txt")]);
    view.show(ev("token_delta", { text: "two" }));
    view.show(ev("status", { phase: "verifying" }));
    view.show(ev("done", { terminal_state: "succeeded" }));
    view.changed([file("a.txt"), file("b.txt")]);
    expect(short(view).slice(1)).toEqual(["text: one two", "changes: a.txt, b.txt"]);
    view.changed([]);
    expect(short(view).slice(1)).toEqual(["text: one two"]);
  });

  it("tells its screen of every change, with a new number for what is another one now", () => {
    let changes = 0;
    const view = new View(() => 0);
    view.onChange = () => {
      changes += 1;
    };
    const ev = told();
    view.begins({ runId: "run-1", goal: "x", contextWindow: null });
    view.show(ev("token_delta", { text: "a" }));
    const before = view.blocks[1]?.rev;
    view.show(ev("token_delta", { text: "b" }));
    expect(view.blocks[1]?.rev).not.toBe(before);
    expect(changes).toBe(3);
  });

  it("has each last check once: the receipt says it, and a round before stays to be seen", () => {
    const view = new View();
    const say = told();
    const check = (outcome: string) =>
      say("status", { phase: "check", check_id: "tests", outcome, detail: "d", required: true });
    view.begins({ runId: "run-1", goal: "g", contextWindow: null });
    view.show(check("failed"));
    view.show(say("status", { phase: "repair", round: 1 }));
    view.show(check("passed"));
    view.changed([{ path: "a", how: "new", added: 1, removed: 0, lines: [], why: null }]);
    view.ends(receipt());
    expect(view.blocks.map(({ kind }) => kind)).toEqual([
      "person",
      "check",
      "note",
      "changes",
      "receipt",
    ]);
  });
});

describe("a provider that ends a run", () => {
  it("is quoted, and below the receipt stands what helps now", () => {
    const [view, ev] = [begun(), told()];
    const said = "prompt is\n too\u001b[2J long";
    view.show(
      ev("status", { phase: "refused", turn: 1, reason: "request_too_large", status: 400, said }),
    );
    view.ends(receipt({ terminal_state: "failed", state_reason: "request_too_large" }));
    const [, words, end, next] = short(view);
    expect(words).toBe("note: the provider refuses (HTTP 400): prompt is too[2J long");
    expect(end).toBe("receipt failed");
    expect(next).toMatch(/^note: .*\/compact/);
  });

  it("says nothing more when the reason says it all", () => {
    const view = begun();
    view.ends(receipt({ terminal_state: "failed", state_reason: "repeated_failure" }));
    expect(short(view).at(-1)).toBe("receipt failed");
  });
});
