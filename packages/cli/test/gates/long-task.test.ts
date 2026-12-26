/**
 * One task of fifty turns in the program itself, with the real kernel, store and tools (plan §18 M1, §7.2, §7.3, H6): what every request
 * begins with, and what is still there after each compaction.
 * stands in: the replay server, for a real model, which would cost money and would not say the same twice.
 */
import { writeFileSync } from "node:fs";
import type { ContractTypes } from "@harness/protocol";
import { CORE_TOKENS, corePrompt, estimate } from "@harness/tools";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  args,
  call,
  calls,
  closeReplays,
  says,
  text,
} from "../../../runtime/test/support/replay.ts";
import { measured } from "../support/profile.ts";
import { flat } from "../support/team.ts";
import { Workshop, writes } from "../support/workshop.ts";

type Pinned = ContractTypes["PinnedSessionState"];
type Request = Awaited<ReturnType<Workshop["scene"]>>["player"]["requests"][number]["request"];

const TURNS = 50;
const WINDOW = 20_000;
const GOAL = "Διόρθωσε το β.txt, χωρίς νέες εξαρτήσεις, please";
const CHECK = "test -f ν44.txt";
const STATE = /^<session_state epoch="(\d+)">\n([^\n]*)\n<\/session_state>\n/;

/** Turn after turn a long file is read, each fifth turn changes a file, and one turn runs a script. */
const turnOf = (at: number) => {
  if (at % 5 === 4) return writes(`ν${at}.txt`, `${at}\n`, `c${at}`);
  if (at === 7)
    return calls(
      call("c7", "code"),
      args({ script: 'return (await tools.read({ path: "a.txt" })).text.length' }),
    );
  return calls(call(`c${at}`, "read"), args({ path: at === 11 ? "none.txt" : `μ${at % 4}.txt` }));
};
/** What the turns before this request have changed, in the order of git. */
const changedBefore = (request: number): string[] =>
  Array.from({ length: request }, (_, at) => at)
    .filter((at) => at % 5 === 4)
    .map((at) => `ν${at}.txt`)
    .sort();

let shop: Workshop;
let requests: Request[];
let head: string;
let contract: ContractTypes["TaskContract"];

/** The state that stands in the first message after the prompt, or null before the first compaction. */
function stateIn({ messages }: Request): { epoch: number; pinned: Pinned } | null {
  const first = messages.find(({ role }) => role !== "system");
  const found = STATE.exec(first?.text ?? "");
  return found === null ? null : { epoch: Number(found[1]), pinned: JSON.parse(found[2] ?? "") };
}
const epochOf = (request: Request): number => stateIn(request)?.epoch ?? 0;

beforeAll(async () => {
  shop = await Workshop.open();
  const { url } = await shop.scene([says(text("Έτοιμο."))]);
  for (const flag of ["context.compaction", "tools.code_mode", "tools.deferral"])
    expect((await shop.cli(["flags", "set", flag, "on"])).exit).toBe(0);
  const model = { id: "replay-model", context_window: WINDOW, max_output_tokens: 1_024 };
  const provider = { id: "replay", dialect: "openai", base_url: `${url}/v1` };
  shop.models({
    default: "replay/replay-model",
    providers: [{ ...provider, models: [model] }],
  });
  for (const name of [0, 1, 2, 3]) {
    const lines = Array.from({ length: 60 }, (_, at) => `γραμμή ${at} του αρχείου μ${name}`);
    writeFileSync(shop.inProject(`μ${name}.txt`), `${lines.join("\n")}\n`);
  }
  shop.git("add", ".");
  shop.git("commit", "--quiet", "-m", "files");
  // A script is only for a model that was measured, so one run names it first.
  expect((await shop.cli(["run", "Είσαι εδώ;"])).exit).toBe(0);
  await measured(shop, { code_mode: true });
  const turns = Array.from({ length: TURNS - 1 }, (_, at) => turnOf(at));
  const server = await shop.modelSays([...turns, says(text("Έτοιμο."))]);
  head = shop.git("rev-parse", "HEAD").trim();
  const ran = await shop.cli(["run", GOAL, "-m", "accept-edits", "--check", CHECK]);
  expect(ran.exit, flat(ran)).toBe(0);
  requests = server.player.requests.map(({ request }) => request);
  const { runs } = await shop.at.system.call("run.list", { limit: 1 });
  contract = (await shop.at.system.call("run.get", { run_id: runs[0]?.run_id ?? "" })).contract;
}, 240_000);
afterAll(async () => {
  await closeReplays();
  await shop.close();
});

describe("a task of fifty turns", () => {
  it("begins with a prompt and six direct tools that cost no more than their budget", () => {
    const [first] = requests;
    const prompt = first?.messages.find(({ role }) => role === "system")?.text ?? "";
    const core = corePrompt({ contract });
    expect(prompt.startsWith(core)).toBe(true);
    // The list of tools on the shelf and the words of the project have limits of their own. Whatever else comes after the core counts.
    const rest = prompt
      .slice(core.length)
      .replace(/\n\n<project_file [\s\S]*$/, "")
      .replace(/\n\nMore tools, by name.*(?:\n- .*)*/, "");
    const tools = first?.tools ?? [];
    expect(tools.map(({ name }) => name).sort()).toEqual(
      ["read", "edit", "write", "bash", "code", "tool_search"].sort(),
    );
    const cost = tools.reduce(
      (sum, tool) => sum + estimate(JSON.stringify(tool)),
      estimate(core + rest),
    );
    expect(cost).toBeGreaterThan(500);
    expect(cost).toBeLessThanOrEqual(CORE_TOKENS);
  });

  it("sends the same beginning every time, and only adds to it between two compactions", () => {
    expect(requests).toHaveLength(TURNS);
    const beginnings = requests.map(({ messages, tools }) =>
      JSON.stringify([tools, messages.filter(({ role }) => role === "system")]),
    );
    expect(new Set(beginnings).size).toBe(1);
    const epochs = requests.map(epochOf);
    // A compaction comes more than once, and never without turns between two of them.
    expect(Math.max(...epochs)).toBeGreaterThanOrEqual(2);
    let kept = 0;
    for (const [at, now] of requests.entries()) {
      const before = requests[at - 1];
      if (before === undefined || epochOf(before) !== epochOf(now)) continue;
      expect(now.messages.slice(0, before.messages.length)).toEqual(before.messages);
      expect(now.messages.length).toBeGreaterThan(before.messages.length);
      kept += 1;
    }
    expect(kept).toBe(TURNS - 1 - Math.max(...epochs));
  });

  it("has every pinned field word for word after each compaction", () => {
    let compactions = 0;
    for (const [at, request] of requests.entries()) {
      const state = stateIn(request);
      const before = requests[at - 1];
      if (state === null || before === undefined) continue;
      if (epochOf(before) === state.epoch) {
        expect(state).toEqual(stateIn(before));
        continue;
      }
      compactions += 1;
      expect(state.epoch).toBe(compactions);
      expect(state.pinned).toEqual({
        project_id: contract.project.project_id,
        repo_root: shop.root,
        git_branch: "main",
        git_head_sha: head,
        active_contract: contract,
        open_acs: contract.acceptance_checks.map(({ check_id }) => check_id),
        modified_files: changedBefore(at),
        key_decisions: [],
        language_preference: "el",
        active_constraints: ["May change: ."],
      });
      expect(state.pinned.active_contract?.goal).toBe(GOAL);
      expect(state.pinned.active_contract?.acceptance_checks[0]?.target).toBe(CHECK);
    }
    expect(compactions).toBe(epochOf(requests[TURNS - 1] as Request));
  });
});
