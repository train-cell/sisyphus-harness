/**
 * What the hooks said lately, through the page (plan §12, H5): each hook has its newest runs, with their time, their end and the first
 * lines of their words. Over real runs with real hooks in the real kernel; only the model is played.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { SiteHooks } from "@harness/bff";
import { afterAll, afterEach, beforeAll, expect, it } from "vitest";
import { contractOf } from "../../../runtime/test/support/contract.ts";
import { closeReplays, says, text } from "../../../runtime/test/support/replay.ts";
import { signedIn, startPage, stopPages } from "../support/web-page.ts";
import { Workshop, writes } from "../support/workshop.ts";

/** Built from parts, so that no file of the project holds a word that looks like a key. It stands over the end of what is shown. */
const SECRET = ["korydallos", "5512", "amvrosia", "88"].join("_");
const LONG = `${"α".repeat(290)}${SECRET}`;

/** Each word of a task has its own answer. */
const ANSWERS = `let input = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (piece) => { input += piece; });
process.stdin.on("end", () => {
  if (input.includes("ΣΠΑΕΙ")) process.exit(3);
  const [action, reason] = input.includes("ΑΠΑΓΟΡΕΥΕΤΑΙ")
    ? ["deny", "όχι αυτό\\nδεύτερη\\nτρίτη\\nτέταρτη"]
    : input.includes("ΜΑΚΡΥ")
      ? ["allow", ${JSON.stringify(LONG)}]
      : ["allow", "εντάξει"];
  process.stdout.write(JSON.stringify({ action, reason }));
});
`;

let shop: Workshop;
let ask: Awaited<ReturnType<typeof signedIn>>;

async function hook(hook_id: string, event: string): Promise<void> {
  const folder = join(shop.at.home, "hooks", hook_id);
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, "hook.mjs"), ANSWERS);
  const manifest = {
    ...{ hook_id, event, priority: 10, security: false, timeout_ms: 10_000 },
    command: ["node", "hook.mjs"],
  };
  writeFileSync(join(folder, "hook.json"), JSON.stringify(manifest));
  expect((await shop.cli(["hooks", "approve", hook_id, "--yes"])).exit).toBe(0);
}

beforeAll(async () => {
  shop = await Workshop.open();
  await shop.scene([says(text("Γεια."))]);
  await hook("hears-tasks", "UserPromptSubmit");
  await hook("hears-calls", "PreToolUse");
  await hook("hears-ends", "Stop");
  ask = await signedIn(await startPage(shop));
}, 120_000);
afterEach(closeReplays);
afterAll(async () => {
  await stopPages();
  await shop.close();
});

async function lately(id: string) {
  const response = await ask("/api/v1/hooks");
  expect(response.status).toBe(200);
  const { data } = (await response.json()) as { data: SiteHooks };
  const found = data.hooks.find(({ hook_id }) => hook_id === id);
  if (found === undefined) throw new Error(`${id} is not in the list`);
  return found.lately;
}

const run = async (goal: string, scene = [says(text("Έγινε."))]) => {
  await shop.modelSays(scene);
  await shop.cli(["run", goal]);
};

it("a hook that never ran has nothing to show", async () => {
  expect(await lately("hears-tasks")).toEqual([]);
}, 60_000);

it("each hook has its newest runs first, with their time, their end and their words, also those at the end of a task", async () => {
  const before = Date.now();
  await run("Γράψε", [writes("β.txt", "δύο\n"), says(text("Έγραψα."))]);
  const [task] = await lately("hears-tasks");
  expect(task).toMatchObject({
    ...{ status: "ok", decision: "allow", verdict: "allow", said: "εντάξει", is_cut: false },
  });
  const at = Date.parse(task?.at ?? "");
  expect(at).toBeGreaterThanOrEqual(before);
  expect(at).toBeLessThanOrEqual(Date.now());
  const [call] = await lately("hears-calls");
  const [end] = await lately("hears-ends");
  expect([call?.said, end?.said]).toEqual(["εντάξει", "εντάξει"]);
  // All three belong to the same run, in the order in which they ran.
  expect(new Set([task?.run_id, call?.run_id, end?.run_id]).size).toBe(1);
  expect(Date.parse(call?.at ?? "")).toBeGreaterThan(at);
  expect(Date.parse(end?.at ?? "")).toBeGreaterThan(Date.parse(call?.at ?? ""));

  // A task that a hook refuses sends no request at all, and its words are what a person looks for.
  await run("Κάνε κάτι που ΑΠΑΓΟΡΕΥΕΤΑΙ");
  const [newest, older] = await lately("hears-tasks");
  expect(newest).toMatchObject({ decision: "deny", verdict: "deny" });
  expect(newest).toMatchObject({ said: "όχι αυτό\nδεύτερη\nτρίτη", is_cut: true });
  expect(older).toEqual(task);
}, 120_000);

it("a hook that broke has its end and no words", async () => {
  await run("Τι ΣΠΑΕΙ εδώ;");
  // The program tells the model the date and the branch in messages of their own, and the hook of the messages is asked about those too.
  expect((await lately("hears-tasks")).find(({ status }) => status !== "ok")).toMatchObject({
    ...{ status: "crash", decision: null, verdict: "allow", said: null, is_cut: false },
  });
}, 60_000);

it("only the five newest are shown, of whatever run they are", async () => {
  for (const what of ["ένα", "δύο", "τρία"]) await run(`Τι είναι το ${what};`);
  const all = await lately("hears-ends");
  expect(new Set(all.map(({ run_id }) => run_id)).size).toBe(5);
  expect(all.map(({ at }) => at)).toEqual(
    all
      .map(({ at }) => at)
      .sort()
      .reverse(),
  );
  // There were six.
  const { runs } = await shop.at.system.call("run.list", {});
  expect(runs.length).toBe(6);
  expect(all.map(({ run_id }) => run_id)).toEqual(runs.slice(0, 5).map(({ run_id }) => run_id));
}, 120_000);

it("what the harness tries for itself in the night takes no run of the person out of the list", async () => {
  const before = await lately("hears-ends");
  const { system } = shop.at;
  const [mine] = (await system.call("run.list", { limit: 1 })).runs;
  if (mine === undefined) throw new Error("there is no run");
  // As many as are looked through, and all of them younger.
  for (let n = 0; n < 30; n += 1) {
    const project = { project_id: mine.project_id, root: shop.root, display_name: "έργο" };
    const contract = contractOf({ run_id: `run-trial-${n}`, session_id: mine.session_id, project });
    await system.call("run.submit", { contract, origin_id: "evolve_trial" });
    await system.call("run.cancel", { run_id: contract.run_id });
  }
  expect(before.length).toBe(5);
  expect(await lately("hears-ends")).toEqual(before);
  // A job of the person is theirs, also when the clock has started it.
  const project = { project_id: mine.project_id, root: shop.root, display_name: "έργο" };
  const contract = contractOf({ run_id: "run-of-a-job", session_id: mine.session_id, project });
  await system.call("run.submit", { contract, origin_id: "cron_run" });
  await system.call("run.cancel", { run_id: contract.run_id });
  await system.call("ledger.write_span", {
    ...{ trace_id: contract.run_id, name: "harness.hook.exec", status: "OK", events: [] },
    ...{ start_ns: 0, end_ns: 1_000_000 },
    attributes: { hook_id: "secret-in-command", hook_status: "ok", verdict: "allow" },
  });
  expect(await lately("secret-in-command")).toMatchObject([{ run_id: contract.run_id }]);
}, 120_000);

it("a stored secret in the words is hidden before they are cut, so that no half of it is shown", async () => {
  await run("Τι είναι ΜΑΚΡΥ εδώ;");
  // Of the same task it has said something else about the messages of the program after it.
  expect((await lately("hears-tasks"))[0]?.said).toBe("εντάξει");
  const long = async () => (await lately("hears-tasks")).find(({ is_cut }) => is_cut);
  expect((await long())?.said).toBe(`${"α".repeat(290)}${SECRET.slice(0, 10)}`);
  await shop.at.owner.call("trust.secret_set", { name: "planted", value: SECRET });
  expect((await long())?.said).toBe(`${"α".repeat(290)}${"*".repeat(10)}`);
}, 60_000);

it("words that the kernel has taken away are said to be gone, and a run of a hook that nobody can read is left out", async () => {
  const { runs } = await shop.at.system.call("run.list", { limit: 1 });
  const [last] = runs;
  if (last === undefined) throw new Error("there is no run");
  const span = (attributes: Record<string, string>) =>
    shop.at.system.call("ledger.write_span", {
      ...{ trace_id: last.run_id, name: "harness.hook.exec", status: "OK", events: [] },
      ...{ start_ns: 3_600_000_000_000, end_ns: 3_600_000_000_000 },
      attributes: { hook_id: "protected-path", decision: "log", verdict: "allow", ...attributes },
    });
  await span({ hook_status: "ok", said_sha256: "0".repeat(64) });
  await span({ hook_status: "something else" });
  // A digest that is none is one that leads to nothing, and the page has all the rest.
  await span({ hook_status: "ok", said_sha256: "no digest" });
  const gone = {
    at: new Date(Date.parse(last.created_at) + 3_600_000).toISOString(),
    ...{ run_id: last.run_id, status: "ok", decision: "log", verdict: "allow" },
    ...{ said: null, is_cut: false },
  };
  expect(await lately("protected-path")).toEqual([gone, gone]);
}, 60_000);

it("empty lines around the words are no lines of them", async () => {
  for (const [at, words] of ["\n\n\nπρώτη\nδεύτερη", "πρώτη\nδεύτερη\nτρίτη\n"].entries()) {
    const { runs } = await shop.at.system.call("run.list", { origin_id: "user", limit: 1 });
    const [last] = runs;
    if (last === undefined) throw new Error("there is no run");
    const { sha256 } = await shop.at.system.call("store.put_blob", {
      ...{ project_id: last.project_id, retention_class: "session" },
      data_hex: Buffer.from(words, "utf8").toString("hex"),
    });
    const end_ns = 7_200_000_000_000 + at * 1_000_000;
    await shop.at.system.call("ledger.write_span", {
      ...{ trace_id: last.run_id, name: "harness.hook.exec", status: "OK", events: [] },
      ...{ start_ns: end_ns, end_ns },
      attributes: {
        ...{ hook_id: "protected-path", hook_status: "ok", decision: "log", verdict: "allow" },
        said_sha256: sha256,
      },
    });
    expect((await lately("protected-path"))[0]).toMatchObject({
      ...{ said: words.trim(), is_cut: false },
    });
  }
}, 60_000);
