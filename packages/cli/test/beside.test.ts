/** Compaction beside the conversation in a real run: a person types while the summary is made, and nothing gets lost (plan 7.3). */
import { writeFileSync } from "node:fs";
import type { ContractTypes } from "@harness/protocol";
import { SessionMessages } from "@harness/runtime";
import { afterAll, afterEach, beforeAll, expect, it } from "vitest";
import { args, call, calls, closeReplays, says, text } from "../../runtime/test/support/replay.ts";
import { bash, Workshop } from "./support/workshop.ts";

let shop: Workshop;
beforeAll(async () => {
  shop = await Workshop.open();
});
afterEach(closeReplays);
afterAll(() => shop.close());

type Receipt = ContractTypes["ResultReceipt"] & { answer: string };
const FLAG = "context.background_compaction";
const TYPED = "Στάσου: μόνο το «a.txt» 🐑, και τίποτε άλλο!";
const read = (path: string, id: string) => calls(call(id, "read"), args({ path }));

/**
 * A run that reads two long files, asks one question, and gets a message while the question is open. After the second file the
 * window is filled up to the point, so the summary is begun before the question and used after it.
 */
async function runWithMessage() {
  const server = await shop.scene([
    read("μεγάλο1.txt", "c1"),
    read("μεγάλο2.txt", "c2"),
    bash("touch x", "c3"),
    says(text("Εντάξει, μόνο το a.txt.")),
  ]);
  for (const name of [1, 2]) {
    const lines = Array.from({ length: 150 }, (_, at) => `γραμμή ${at} του αρχείου ${name}`);
    writeFileSync(shop.inProject(`μεγάλο${name}.txt`), `${lines.join("\n")}\n`);
  }
  const model = { id: "replay-model", context_window: 17_000, max_output_tokens: 1_024 };
  const base_url = `${server.url}/v1`;
  shop.models({
    default: "replay/replay-model",
    providers: [{ id: "replay", dialect: "openai", base_url, models: [model] }],
  });
  const going = shop.cli(["run", "Διάβασε τα αρχεία", "--wait-minutes", "5", "--json"]);
  const code = await shop.questionCode();
  const { runs } = (await shop.cli(["history", "--json"])).json() as {
    runs: { run_id: string }[];
  };
  const run = await shop.at.system.call("run.get", { run_id: runs[0]?.run_id ?? "" });
  await new SessionMessages(shop.at.system, run.session_id).steer(run.run_id, TYPED);
  await shop.cli(["deny", code]);
  const done = await going;
  return { done, requests: server.player.requests.map((one) => JSON.stringify(one)) };
}

it("goes on while the summary is made, and keeps what a person types meanwhile", async () => {
  expect((await shop.cli(["flags", "set", FLAG, "on"])).exit).toBe(0);
  const { done, requests } = await runWithMessage();
  const receipt = done.json() as Receipt;
  expect([receipt.answer, receipt.terminal_state]).toEqual([
    "Εντάξει, μόνο το a.txt.",
    "succeeded",
  ]);
  expect(done.err).toContain("the conversation was shortened");
  // The turn with the question began while the summary was made, and it had the whole conversation.
  expect(requests).toHaveLength(4);
  expect(requests[2]).toContain("γραμμή 77 του αρχείου 1");
  expect(requests[2]).not.toContain("session_state");
  const last = requests[3] ?? "";
  expect(last.split(TYPED)).toHaveLength(2);
  expect(last).toContain("session_state");
  expect(last).not.toContain("γραμμή 77 του αρχείου 1");
  expect(last).toContain("- read μεγάλο1.txt");
});

it("does nothing of it while the flag is off", async () => {
  expect((await shop.cli(["flags", "set", FLAG, "off"])).exit).toBe(0);
  const { done, requests } = await runWithMessage();
  expect((done.json() as Receipt).terminal_state).toBe("succeeded");
  expect(done.err).not.toContain("shortened");
  expect(requests.at(-1)).toContain("γραμμή 77 του αρχείου 1");
  expect(requests.at(-1)?.split(TYPED)).toHaveLength(2);
});
