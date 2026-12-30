/** The summary of a shortened conversation by the model of the run (`context.model_summary`, plan 7.3, H6): in a real run, over the command line. */
import { writeFileSync } from "node:fs";
import type { ContractTypes } from "@harness/protocol";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { args, call, calls, closeReplays, says, text } from "../../runtime/test/support/replay.ts";
import { Workshop } from "./support/workshop.ts";

let shop: Workshop;
beforeAll(async () => {
  shop = await Workshop.open();
  for (const flag of ["context.compaction", FLAG])
    expect((await shop.cli(["flags", "set", flag, "on"])).exit).toBe(0);
});
afterEach(closeReplays);
afterAll(() => shop.close());

type Receipt = ContractTypes["ResultReceipt"] & { answer: string };
const FLAG = "context.model_summary";
const GOAL = "Διάβασε τα αρχεία, και μην αλλάξεις ΤΙΠΟΤΑ: ούτε κενό";
const SAID = "Το πρώτο και το δεύτερο αρχείο έχουν μόνο γραμμές με αύξοντα αριθμό.";
const read = (path: string, id: string) => calls(call(id, "read"), args({ path }));
const summaryOf = (request: string | undefined) => request?.includes("You shorten the older part");

/** A run that reads two long files. Before its third request the window is filled up to the point, and what comes then is `third`. */
async function ran(...third: unknown[]) {
  const server = await shop.scene([
    read("μεγάλο1.txt", "c1"),
    read("μεγάλο2.txt", "c2"),
    ...third,
    says(text("Έτοιμο.")),
  ]);
  for (const name of [1, 2]) {
    const lines = Array.from({ length: 150 }, (_, at) => `γραμμή ${at} του αρχείου ${name}`);
    writeFileSync(shop.inProject(`μεγάλο${name}.txt`), `${lines.join("\n")}\n`);
  }
  const model = { id: "replay-model", context_window: 17_000, max_output_tokens: 1_024 };
  shop.models({
    default: "replay/replay-model",
    providers: [{ id: "replay", dialect: "openai", base_url: `${server.url}/v1`, models: [model] }],
  });
  const done = await shop.cli(["run", GOAL, "--json"]);
  const requests = server.player.requests.map((one) => JSON.stringify(one));
  return { done, receipt: done.json() as Receipt, requests, last: requests.at(-1) ?? "" };
}

/** The requests in the record of a run, and what all of them have used. */
async function tokensOf(run_id: string): Promise<{ requests: number; tokens: number }> {
  const { events } = await shop.at.system.call("run.events", { run_id, after_seq: 0 });
  const used = events.flatMap(({ payload }) => {
    const { phase, use } = payload as { phase?: string; use?: { tokens: number } };
    return phase === "answer" || phase === "aside" ? [use?.tokens ?? 0] : [];
  });
  return { requests: used.length, tokens: used.reduce((sum, one) => sum + one, 0) };
}

const counted = (turn: object, prompt_tokens: number) => ({
  ...turn,
  usage: { dialect: "openai", prompt_tokens, completion_tokens: 10, cached_tokens: 0 },
});

describe("a model that writes the summary", () => {
  it("is the one of the run, asked once and without tools, and its words go on", async () => {
    const { done, receipt, requests, last } = await ran(counted(says(text(SAID)), 5_000));
    expect([receipt.answer, receipt.terminal_state]).toEqual(["Έτοιμο.", "succeeded"]);
    expect(requests.map(summaryOf)).toEqual([false, false, true, false]);
    expect(done.err).toContain("the conversation was shortened");
    expect(done.err).not.toContain("the rules have written it");
    expect(last).toContain(SAID);
    expect(last).not.toContain("γραμμή 77 του αρχείου 1");
    // What the person said is theirs, letter by letter, and no summary of it.
    expect(last).toContain(`- ${GOAL}`);
    // The question is one of the four requests that the run has paid for.
    const { requests: paid, tokens } = await tokensOf(receipt.run_id);
    expect(paid).toBe(4);
    expect(tokens).toBeGreaterThan(5_010);
  });

  it.each<[string, object, string]>([
    ["refuses", { chunks: [], finish: { error: { status: 500 } } }, "ERR_ASIDE_BROKEN"],
    ["makes a file up", says(text("Το λάθος είναι στο src/other.py.")), "ERR_SUMMARY_INVENTED"],
  ])("leaves it to the rules when it %s, and the person hears why", async (_what, third, code) => {
    const { done, receipt, requests, last } = await ran(third);
    expect([receipt.answer, receipt.terminal_state]).toEqual(["Έτοιμο.", "succeeded"]);
    expect(requests.map(summaryOf)).toEqual([false, false, true, false]);
    expect(done.err).toContain(`(${code}), so the rules have written it`);
    expect(last).toContain("- read μεγάλο1.txt");
    expect(last).not.toContain("src/other.py");
  });

  it("writes beside the conversation when that switch is on, and nobody waits for it", async () => {
    const beside = "context.background_compaction";
    expect((await shop.cli(["flags", "set", beside, "on"])).exit).toBe(0);
    const summary = {
      ...says(text(SAID)),
      when: { system_contains: "You shorten the older part" },
    };
    const { receipt, requests, last } = await ran(
      summary,
      calls(call("c3", "read"), args({ path: "a.txt" })),
      calls(call("c4", "read"), args({ path: "a.txt" })),
    );
    expect((await shop.cli(["flags", "set", beside, "off"])).exit).toBe(0);
    expect(receipt.terminal_state).toBe("succeeded");
    expect(requests.filter(summaryOf)).toHaveLength(1);
    // The request of that turn went out with the whole conversation.
    const at = requests.findIndex(summaryOf);
    const others = requests.filter((one) => !summaryOf(one));
    expect(at).toBeGreaterThan(1);
    expect(others[2]).toContain("γραμμή 77 του αρχείου 1");
    expect(last).toContain(SAID);
    expect(last).not.toContain("γραμμή 77 του αρχείου 1");
  });

  it("is not asked while the switch is off", async () => {
    expect((await shop.cli(["flags", "set", FLAG, "off"])).exit).toBe(0);
    const { done, requests, last } = await ran();
    expect((await shop.cli(["flags", "set", FLAG, "on"])).exit).toBe(0);
    expect(requests.map(summaryOf)).toEqual([false, false, false]);
    expect(done.err).toContain("the conversation was shortened");
    expect(last).toContain("- read μεγάλο1.txt");
  });
});
