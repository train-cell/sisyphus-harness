/**
 * A task that goes on with a conversation reads the state of its project once before the first request (plan §7.3, §19.9 round 4), as a new
 * task does, and the state is that of the folder in which the conversation works. Git, the kernel and the files are the real ones.
 * stands in: the replay server, for a model, which would cost money.
 */
import { ChildProcess, execFileSync } from "node:child_process";
import { mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { KernelClient } from "@harness/protocol";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { closeReplays, says, text } from "../../runtime/test/support/replay.ts";
import { flat } from "./support/team.ts";
import { Workshop, writes } from "./support/workshop.ts";

let shop: Workshop;
beforeEach(async () => {
  shop = await Workshop.open();
});
afterEach(async () => {
  vi.restoreAllMocks();
  await closeReplays();
  await shop.close();
});

const said = (words: string) => says(text(words));
const commit = (name: string) => {
  writeFileSync(shop.inProject(name), `${name}\n`);
  shop.git("add", name);
  shop.git("-c", "user.name=t", "-c", "user.email=t@localhost", "commit", "--quiet", "-m", name);
  return shop.git("rev-parse", "HEAD").trim();
};
/** The commit from which the task counts its changes, and the folder that it works in. */
async function beganAt(run_id: string): Promise<{ base: string | null; root: string }> {
  const { contract } = await shop.at.system.call("run.get", { run_id });
  const { base_revision = null, project } = contract as unknown as {
    base_revision?: string | null;
    project: { root: string };
  };
  return { base: base_revision, root: project.root };
}
const task = async (...words: string[]) => {
  const done = await shop.cli(["run", ...words, "--json"]);
  expect(done.exit, flat(done)).toBe(0);
  return beganAt((done.json() as { run_id: string }).run_id);
};

const programs = ChildProcess.prototype as unknown as {
  spawn(options: { readonly args?: readonly string[] }): unknown;
};
const { spawn } = programs;
const { call } = KernelClient.prototype;

/** The conversation of the newest task. */
async function newest(): Promise<string> {
  const { runs } = await shop.at.system.call("run.list", { origin_id: "user", limit: 1 });
  return (await shop.at.system.call("run.get", { run_id: runs[0]?.run_id ?? "" })).session_id;
}

/** The questions to git before the first request of a task: the folder and the command of each. */
async function askedBy(...words: string[]): Promise<string[]> {
  const asked: string[] = [];
  let isReady = false;
  // watches: every program that is started
  vi.spyOn(programs, "spawn").mockImplementation(function (this: unknown, options) {
    const [name, ...args] = options.args ?? [];
    const command = args.find((word) => ["config", "status", "ls-files"].includes(word));
    if (name === "git" && !isReady) asked.push(`${args[args.indexOf("-C") + 1]} ${command}`);
    return spawn.call(this as never, options);
  });
  // watches: the real kernel, which keeps the context of a request when it is ready
  vi.spyOn(KernelClient.prototype, "call").mockImplementation(function (
    this: KernelClient,
    ...given: Parameters<typeof call>
  ) {
    if (given[0] === "ledger.save_turn_snapshot") isReady = true;
    return call.apply(this, given);
  } as typeof call);
  await task(...words);
  vi.restoreAllMocks();
  return asked;
}

it("asks git before the first request exactly what a new task asks, and takes the state of now", async () => {
  await shop.scene([said("Ναι."), said("Ναι."), said("Ναι.")]);
  const first = await askedBy("Τι έχει εδώ;");
  expect(first.filter((one) => one.endsWith(" status"))).toHaveLength(2);
  const now = commit("νέο.txt");
  expect(await askedBy("--continue", "Και τώρα;")).toEqual(first);
  const { base, root } = await task("--continue", "Σίγουρα;");
  expect([base, root]).toEqual([now, realpathSync(shop.inProject("."))]);
});

it("begins from the state of the copy when the conversation works in one, whatever the project has meanwhile", async () => {
  await shop.scene([writes("b.txt", "νέο\n"), said("Έγινε."), said("Ένα αρχείο.")]);
  const first = await task("Γράψε το b.txt", "-m", "worktree", "--no-check");
  expect(first.root).not.toBe(realpathSync(shop.inProject(".")));
  const later = commit("c.txt");
  const next = await task("--continue", "--no-check", "Τι έφτιαξες;");
  expect(next).toEqual(first);
  expect(next.base).not.toBe(later);
});

it("reads the project again when a person was asked meanwhile, who can take as long as they like", async () => {
  expect((await shop.cli(["flags", "set", "context.follow_up_rules", "on"])).exit).toBe(0);
  await shop.scene([said("Ναι."), said("Ναι."), said("Ναι.")]);
  const other = join(realpathSync(join(shop.at.home, "..")), "another-project");
  mkdirSync(other);
  execFileSync("git", ["init", "--quiet", "-b", "main", other]);
  expect((await shop.cli(["run", "Έτρεξα τα τεστ."], { cwd: other })).exit).toBe(0);
  const { root } = await task("Τι έχει εδώ;");
  let now = "";
  const answer = () => {
    now = commit("άλλο.txt");
    return "1";
  };
  const done = await shop.cli(["run", `Δες το ${other}`, "--session", await newest()], {
    ...{ isTerminal: true, replies: [["Which one?", answer]] },
  });
  expect(done.exit, flat(done)).toBe(0);
  expect(now).toMatch(/^[0-9a-f]{40}$/);
  const { runs } = await shop.at.system.call("run.list", { origin_id: "user", limit: 1 });
  expect(await beganAt(runs[0]?.run_id ?? "")).toEqual({ base: now, root });
});
