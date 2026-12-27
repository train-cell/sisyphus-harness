/**
 * A tool pack that the harness has grown, in use in the real program (plan §12, §10.7, H3; decision D51): the gate, the owner's yes, a
 * kernel that runs the program of the pack, and a model that finds its tool with `tool_search` and calls it. The kernel, the store, the
 * kit, the gate and the program are the real ones.
 * stands in: the replay server, which says what the test wants, for a real model, which would cost money. The word of the gate is written
 * by the kernel's own function (`Changes`): it stands in for a whole trial of the arena, some two thousand attempts. Everything after the
 * word is the kernel's own work.
 */
import { chmodSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import {
  args,
  call,
  calls,
  closeReplays,
  says,
  text,
} from "../../../runtime/test/support/replay.ts";
import { Changes, folderTexts, TOOL_PACK } from "../support/changes.ts";
import { heardOf } from "../support/heard.ts";
import { Workshop } from "../support/workshop.ts";

const FIXTURE = fileURLToPath(new URL("./fixtures/echo-pack", import.meta.url));
const PACK = "echo-pack";
/** The name that the model reads for the tool: the ID of the pack and the name of the tool (`nameOf` in toolpacks.ts). */
const TOOL = "organ__echo-pack__echo";
/** Made up: the shape of a key, not one. Built here, so that no file of the repository holds it. */
const KEY = ["sk", "TESTKEY", "notreal0123456789abcdef"].join("-");

let shop: Workshop;
let changes: Changes;

/** Version 1 is the fixture as it is. Version 2 differs in one line, the version that it says: the same cases pass for both. */
const v1 = () => folderTexts(FIXTURE);
const v2 = () => ({
  ...v1(),
  "entry.mjs": readFileSync(join(FIXTURE, "entry.mjs"), "utf8").replace(
    "const VERSION = 1;",
    "const VERSION = 2;",
  ),
});

beforeAll(async () => {
  shop = await Workshop.open({ keepsSecrets: true });
  changes = await Changes.in(shop);
  await shop.scene([says(text("Έτοιμο."))]);
  // The tools of a pack are deferred: the model finds them with tool_search, which is offered only with deferral on.
  for (const flag of ["tools.deferral", "tools.grown"]) {
    const on = await shop.cli(["flags", "set", flag, "on"]);
    expect(on.exit, on.out + on.err).toBe(0);
  }
  await changes.tried("echo-pack-1", PACK, v1(), TOOL_PACK);
}, 600_000);
afterEach(closeReplays);
afterAll(() => shop.close());

const search = (id: string, input: unknown) => calls(call(id, "tool_search"), args(input));
/** The model finds the tool by a word, loads its definition, and calls it with these words. */
const callWith = (words: string, id: string) => [
  search(`${id}-1`, { query: "echo" }),
  search(`${id}-2`, { load: [TOOL] }),
  search(`${id}-3`, { call: TOOL, arguments: { text: words } }),
];
const callEcho = (words: string, id = "s") => [...callWith(words, id), says(text("Τέλος."))];

/** The texts of the answers that the model read in its last request. */
function answersOf(requests: readonly { messages: readonly { role: string; text: string }[] }[]) {
  const last = requests.at(-1);
  return (last?.messages ?? []).filter(({ role }) => role === "tool").map(({ text }) => text);
}

/** The names that the model is told of, as tools or on the shelf: a deferred tool is named in the texts, and not in the list of tools. */
function namesOf(
  request:
    | { tools: readonly { name: string }[]; messages: readonly { text: string }[] }
    | undefined,
) {
  const named = (request?.messages ?? []).some(({ text }) => text.includes(TOOL));
  return { listed: (request?.tools ?? []).some(({ name }) => name === TOOL), named };
}

/** One task of the program, with the model's turns. Mode ask, unless the test asks for another. */
async function run(goal: string, turns: unknown[], mode = "ask") {
  const server = await shop.modelSays(turns);
  const done = await shop.cli(["run", goal, "-m", mode, "--json"]);
  const requests = server.player.requests.map(({ request }) => request);
  const runId = () => (done.json() as { run_id: string }).run_id;
  return { done, requests, runId };
}

/**
 * Whether the call of the tool that waits is in flight: the model has been sent its third request, and its answer is that call. The model
 * is sent the answer of the call only after the call has ended, so until a fourth request the run is open and the call has not ended.
 */
async function callInFlight(server: {
  player: { requests: readonly unknown[] };
}): Promise<boolean> {
  const until = Date.now() + 30_000;
  while (Date.now() < until) {
    if (server.player.requests.length >= 3) return true;
    await new Promise((done) => setTimeout(done, 50));
  }
  return false;
}

describe("a tool pack in use, called by the model through tool_search", () => {
  it("is in use with the digest of its version, and the model finds it, calls it with Greek input, and reads the answer", async () => {
    expect(await changes.live(PACK)).toMatch(/^[0-9a-f]{64}$/);
    const { done, requests, runId } = await run(
      "Επανάλαβε: Γεια σου κόσμε",
      callEcho("Γεια σου κόσμε"),
    );
    expect(done.exit, done.out + done.err).toBe(0);
    // Mode ask, and nobody to say yes: a call that asked a person would have left a question open.
    expect((await shop.at.owner.call("trust.approval_list", {})).questions).toEqual([]);
    expect(answersOf(requests).join("\n")).toContain('{"echo":"Γεια σου κόσμε"}');
    const used = await heardOf(shop.at.system, runId());
    expect(used).toEqual(
      expect.objectContaining({
        parts: expect.arrayContaining([expect.objectContaining({ part_id: PACK })]),
      }),
    );
    // The record keeps used and idle apart: a pack that was called is not also counted as idle.
    expect(used?.offered).not.toContain(PACK);
  });

  it("counts a pack that is at hand and not called as offered, and not as used", async () => {
    const idle = await run("Χωρίς κλήση", [says(text("Εντάξει."))]);
    expect(idle.done.exit, idle.done.out + idle.done.err).toBe(0);
    const used = await heardOf(shop.at.system, idle.runId());
    expect(used?.offered).toContain(PACK);
    expect(used?.parts.map(({ part_id }) => part_id)).not.toContain(PACK);
  });

  it("gives the model no answer with a made-up key in it, because the key is taken out before the model reads it", async () => {
    const { done, requests } = await run("Επανάλαβε το κλειδί", callEcho(KEY, "k"));
    expect(done.exit, done.out + done.err).toBe(0);
    const answers = answersOf(requests).join("\n");
    expect(answers, answers).toMatch(/\{"echo":"/);
    expect(answers).not.toContain(KEY);
  });

  it("makes a failed call of the refusal of the program, and an answer that says ok false inside is an answer", async () => {
    const refused = await run("Χαλασμένο κείμενο", callEcho("ab\u0007c", "r"));
    expect(refused.done.exit, refused.done.out + refused.done.err).toBe(0);
    expect(answersOf(refused.requests).join("\n")).toContain("ERR_TEXT");
    expect(answersOf(refused.requests).join("\n")).toContain("organ__echo-pack__echo answers: ");

    const inside = await run("Απάντηση με ok: false", callEcho("inside", "i"));
    expect(inside.done.exit, inside.done.out + inside.done.err).toBe(0);
    const told = answersOf(inside.requests).join("\n");
    expect(told).toContain('"ok":false');
    expect(told).not.toContain("answers:");
  });

  it("makes a failed call when the program throws, when it ends without an answer, and when it never ends", async () => {
    // A throw inside the program's run is a refusal with a code; a process that ends without one has no answer at all.
    const thrown = await run("Κατέρρευσε", callEcho("crash", "c"));
    expect(thrown.done.exit, thrown.done.out + thrown.done.err).toBe(0);
    expect(answersOf(thrown.requests).join("\n")).toContain("ERR_PLUGIN");
    expect(answersOf(thrown.requests).join("\n")).toContain(
      "organ__echo-pack__echo answers: the program breaks",
    );

    const quit = await run("Φεύγει", callEcho("quit", "q"));
    expect(quit.done.exit, quit.done.out + quit.done.err).toBe(0);
    expect(answersOf(quit.requests).join("\n")).toContain("the program gave no answer");

    const endless = await run("Δεν τελειώνει", callEcho("forever", "f"));
    expect(endless.done.exit, endless.done.out + endless.done.err).toBe(0);
    expect(answersOf(endless.requests).join("\n")).toContain("the program did not end in time");
  }, 300_000);

  it("is on the shelf only with the flag on, and in plan mode too, since it reads and changes nothing", async () => {
    expect((await shop.cli(["flags", "set", "tools.grown", "off"])).exit).toBe(0);
    const off = await run("Χωρίς εργαλείο", [says(text("Εντάξει."))]);
    expect(namesOf(off.requests[0])).toEqual({ listed: false, named: false });
    expect((await shop.cli(["flags", "set", "tools.grown", "on"])).exit).toBe(0);
    const on = await run("Με εργαλείο", [says(text("Εντάξει."))]);
    expect(namesOf(on.requests[0])).toEqual({ listed: false, named: true });

    const plan = await run("Σχέδιο", [says(text("Εντάξει."))], "plan");
    expect(namesOf(plan.requests[0])).toEqual({ listed: false, named: true });
  });

  it("is refused when the program in the store has been changed", async () => {
    const root = join(shop.at.home, "store", "artifacts", PACK, "versions");
    const [sha] = readdirSync(root);
    const file = join(root, sha ?? "", "entry.mjs");
    const original = readFileSync(file);
    const mode = statSync(file).mode & 0o777;
    // The store keeps its files read-only; the test changes one of them, as a person with the disk could.
    chmodSync(file, 0o644);
    writeFileSync(file, "export async function run() { return { echo: 'changed' }; }\n");
    try {
      const { done, requests } = await run("Αλλαγμένο", callEcho("Γεια", "x"));
      expect(done.exit, done.out + done.err).toBe(0);
      const told = answersOf(requests).join("\n");
      expect(told, told).not.toMatch(/\{"echo":"/);
      expect(told, told).toMatch(/ERR_/);
    } finally {
      writeFileSync(file, original);
      chmodSync(file, mode);
    }
  });

  it("refuses a new version while a run is open, so the call in flight keeps its version, and the next run has the new one", async () => {
    // Background work (a promotion) waits for a run that a person waits for. The kernel says so, and nothing goes live mid-call.
    const turns = [...callWith("wait", "w"), ...callWith("which", "y"), says(text("Τέλος."))];
    const server = await shop.modelSays(turns);
    const started = shop.cli(["run", "Περίμενε", "-m", "ask", "--json"]);
    const working = await callInFlight(server);
    const attempt = await changes.tried("echo-pack-2", PACK, v2(), TOOL_PACK).then(
      () => "accepted",
      (error: unknown) => String(error),
    );
    const done = await started;
    expect(done.exit, done.out + done.err).toBe(0);
    expect(working, done.out + done.err).toBe(true);
    expect(attempt).toMatch(/background work waits/);
    const told = answersOf(server.player.requests.map(({ request }) => request)).join("\n");
    expect(told).toContain('{"echo":"wait"}');
    expect(told).toContain('{"version":1}');

    await changes.tried("echo-pack-3", PACK, v2(), TOOL_PACK);
    const next = await run("Ποια έκδοση;", callEcho("which", "n"));
    expect(next.done.exit, next.done.out + next.done.err).toBe(0);
    expect(answersOf(next.requests).join("\n")).toContain('{"version":2}');
  }, 900_000);

  it("ends the call that is open when the part is put away in the middle of it, refuses a second call in the same run, and is off the shelf for the next run", async () => {
    // The second call comes after the put-away, in the same run: the run still has the tool on its shelf, so the kernel refuses the call.
    const server = await shop.modelSays([
      ...callWith("wait", "p"),
      ...callWith("Γεια", "q"),
      says(text("Τέλος.")),
    ]);
    const started = shop.cli(["run", "Κράτα το", "-m", "ask", "--json"]);
    const working = await callInFlight(server);
    if (working) await shop.at.owner.call("store.archive_organ", { artifact_id: PACK });
    const done = await started;
    expect(done.exit, done.out + done.err).toBe(0);
    expect(working, done.out + done.err).toBe(true);
    const last = answersOf(server.player.requests.map(({ request }) => request)).join("\n");
    expect(last.match(/this part is put away/g)?.length, last).toBe(2);

    const next = await run("Ξανά", [says(text("Εντάξει."))]);
    expect(next.done.exit, next.done.out + next.done.err).toBe(0);
    expect(namesOf(next.requests[0])).toEqual({ listed: false, named: false });
  }, 300_000);
});
