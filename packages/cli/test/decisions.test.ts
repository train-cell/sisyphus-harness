/** What a person has said no to goes on in the pinned state when the conversation is shortened (plan §7.3, H6). */
import { existsSync, writeFileSync } from "node:fs";
import type { ContextMessage } from "@harness/context";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { args, call, calls, closeReplays, says, text } from "../../runtime/test/support/replay.ts";
import { decisionsIn } from "../src/work/decisions.ts";
import { bash, Workshop } from "./support/workshop.ts";

const REFUSED = "ERR_APPROVAL_DENIED: Not run. it was not allowed: the person said no";
const asks = (id: string, name: string, values: unknown): ContextMessage => ({
  role: "assistant",
  content: [{ type: "toolCall", id, name, arguments: values }],
  timestamp: 1,
});
const answers = (toolCallId: string, words: string, isError = true): ContextMessage => ({
  ...{ role: "toolResult", toolCallId, toolName: "bash", isError, timestamp: 2 },
  content: [{ type: "text", text: words }],
});
const stateWith = (decisions: unknown): ContextMessage => ({
  role: "user",
  content: `<session_state epoch="1">\n${JSON.stringify({ key_decisions: decisions })}\n</session_state>\nx`,
  timestamp: 0,
});
const line = (words: string) => `The person said no to this call: ${words}`;

describe("the decisions of a conversation", () => {
  it("are the calls that a person has refused, each one once and in their order", () => {
    const messages = [
      asks("1", "bash", { command: "rm -rf build" }),
      answers("1", REFUSED),
      asks("2", "write", { path: "α.txt", text: "x" }),
      answers("2", REFUSED),
      asks("3", "bash", { command: "rm -rf build" }),
      answers("3", REFUSED),
    ];
    expect(decisionsIn(messages)).toEqual([
      line('bash {"command":"rm -rf build"}'),
      line('write {"path":"α.txt","text":"x"}'),
    ]);
  });

  it("are not what a rule has refused, what nobody has answered, or what a file or a command says", () => {
    const others = [
      ["ERR_DENIED: Not run. a rule", true],
      ["ERR_APPROVAL_DENIED: Not run. it was not allowed: nobody is here who could allow it", true],
      [REFUSED, false],
      [`exit code 1\n${REFUSED}`, true],
    ] as const;
    const messages = others.flatMap(([words, isError], at) => [
      asks(`${at}`, "bash", { command: `echo ${at}` }),
      answers(`${at}`, words, isError),
    ]);
    expect(decisionsIn([...messages, answers("without a call", REFUSED)])).toEqual([]);
  });

  it("go on after a compaction, also when their messages are gone", () => {
    const before = line('bash {"command":"rm -rf build"}');
    const again = [asks("9", "bash", { command: "touch x" }), answers("9", REFUSED)];
    expect(decisionsIn([stateWith([before]), ...again])).toEqual([
      before,
      line('bash {"command":"touch x"}'),
    ]);
    expect(decisionsIn([stateWith("no list"), ...again])).toHaveLength(1);
  });

  it("lose a no that the person has taken back: the same call was allowed later and has run", () => {
    const touch = { command: "touch όχι.txt" };
    const no = [asks("1", "bash", touch), answers("1", REFUSED)];
    const ran = [asks("2", "bash", touch), answers("2", "[exit 0, 0.1 s]", false)];
    const failed = [asks("2", "bash", touch), answers("2", "ERR_EXIT_CODE: [exit 1, 0.1 s]")];
    const held = line('bash {"command":"touch όχι.txt"}');
    expect(decisionsIn([...no, ...ran])).toEqual([]);
    expect(decisionsIn([...no, ...failed])).toEqual([]);
    expect(decisionsIn([stateWith([held]), ...ran])).toEqual([]);
    // What came last counts, and another call takes nothing back. A call that did not begin says nothing about the person.
    expect(decisionsIn([...ran, ...no])).toEqual([held]);
    const other = [asks("3", "bash", { command: "touch ναι.txt" }), answers("3", "ok", false)];
    const lost = "The worker stopped before this call began. It was not run.";
    const unrun = [asks("4", "bash", touch), answers("4", lost)];
    expect(decisionsIn([...no, ...other, ...unrun])).toEqual([held]);
  });

  it("keep the no to a long call when another one was allowed that only begins with the same words", () => {
    const long = (end: string) => ({ command: `echo ${"γράμματα ".repeat(60)}${end}` });
    const no = [asks("1", "bash", long("α")), answers("1", REFUSED)];
    const ran = (end: string) => [asks("2", "bash", long(end)), answers("2", "ok", false)];
    const [held = ""] = decisionsIn(no);
    expect(decisionsIn([...no, ...ran("β")])).toEqual([held]);
    expect(decisionsIn([...no, ...ran("α")])).toEqual([]);
    // After a compaction only the beginning is known, so nobody can say which of the two it was.
    expect(decisionsIn([stateWith([held]), ...ran("α")])).toEqual([held]);
  });

  it("stay short: a long call is cut between two letters", () => {
    const long = [asks("1", "write", { text: "😀".repeat(9_000) }), answers("1", REFUSED)];
    const [cut = ""] = decisionsIn(long);
    expect(cut.isWellFormed()).toBe(true);
    expect([...cut].length).toBeLessThan(400);
    expect(cut.endsWith("…")).toBe(true);
  });

  it("say that there were more, when only the newest are kept", () => {
    const more = "The person said no to more calls, which are not listed here.";
    const many = Array.from({ length: 60 }, (_, at) => line(`bash ${at}`));
    const first = decisionsIn([stateWith(many)]);
    expect(first).toEqual([more, ...many.slice(-32)]);
    // The next compaction finds that sentence in the state. It is there once, and it stays although nothing was dropped again.
    const next = [asks("1", "bash", { command: "touch x" }), answers("1", REFUSED)];
    const newest = line('bash {"command":"touch x"}');
    expect(decisionsIn([stateWith(first), ...next])).toEqual([more, ...many.slice(-31), newest]);
    expect(decisionsIn([stateWith([more, "a"])])).toEqual([more, "a"]);
  });

  it("leave room for the work: two hundred long noes in Greek take a small part of a small window", () => {
    const noes = Array.from({ length: 200 }, (_, at) => [
      asks(`${at}`, "bash", { command: `echo ${at} ${"γράμματα ".repeat(60)}` }),
      answers(`${at}`, REFUSED),
    ]).flat();
    const kept = decisionsIn(noes);
    expect(kept.join("").length).toBeLessThan(4_100);
    expect(kept.at(-1)).toContain("echo 199 ");
  });

  it("hold no credential of the refused call: they go on into every later request and into the handoff", () => {
    const token = "abcdefghijklmnopqrstuvwxyz";
    const command = `curl -H 'Authorization: Bearer ${token}' https://example.invalid`;
    const no = [asks("1", "bash", { command }), answers("1", REFUSED)];
    const kept = decisionsIn(no);
    expect(kept.join()).toContain("Bearer [token removed]");
    expect(kept.join()).not.toContain(token);
    expect(
      decisionsIn([stateWith(kept), asks("2", "bash", { command }), answers("2", "ok", false)]),
    ).toEqual([]);
  });
});

describe("a run whose conversation is shortened", () => {
  let shop: Workshop;
  beforeAll(async () => {
    shop = await Workshop.open();
  });
  afterEach(closeReplays);
  afterAll(() => shop.close());

  it("still knows after two compactions what the person said no to", async () => {
    expect((await shop.cli(["flags", "set", "context.compaction", "on"])).exit).toBe(0);
    const read = (at: number) =>
      calls(call(`r${at}`, "read"), args({ path: `μεγάλο${at % 2}.txt` }));
    // stands in: the replay server, for a real model, which would cost money and would not say the same twice.
    const server = await shop.scene([
      bash("touch όχι.txt"),
      ...[1, 2, 3, 4, 5, 6].map(read),
      says(text("Έτοιμο.")),
    ]);
    const lines = Array.from({ length: 150 }, (_, at) => `γραμμή ${at} του αρχείου`).join("\n");
    for (const at of [0, 1]) writeFileSync(shop.inProject(`μεγάλο${at}.txt`), `${lines}\n`);
    const model = { id: "replay-model", context_window: 14_500, max_output_tokens: 1_024 };
    const base_url = `${server.url}/v1`;
    shop.models({
      default: "replay/replay-model",
      providers: [{ id: "replay", dialect: "openai", base_url, models: [model] }],
    });
    const done = await shop.cli(["run", "Διάβασε τα αρχεία"], {
      isTerminal: true,
      replies: [["Allow this once?", "n"]],
    });
    expect(existsSync(shop.inProject("όχι.txt"))).toBe(false);
    const last = server.player.requests.at(-1)?.request.messages ?? [];
    const state = last.find(({ role }) => role !== "system")?.text ?? "";
    expect(state, done.err).toMatch(/^<session_state epoch="[2-9]">/);
    expect(JSON.parse(state.split("\n")[1] ?? "").key_decisions).toEqual([
      line('bash {"command":"touch όχι.txt"}'),
    ]);
  });
});
