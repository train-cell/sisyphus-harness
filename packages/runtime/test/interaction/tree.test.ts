/** The session as a tree, with the real kernel (plan 7.6 "Session tree"): go to any entry, branch, fork, and no right comes along. */
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { SessionTree, SessionTrees } from "../../src/interaction/tree.ts";
import type { ContextDoor, History } from "../../src/loop/ports.ts";
import { contractOf } from "../support/contract.ts";
import type { KernelHome } from "../support/kernel-run.ts";
import { args, call, calls, closeReplays, replay, says, text } from "../support/replay.ts";
import { closePlaces, closeTasks, Place, sharedKernel } from "../support/task.ts";

let at: KernelHome;
/** The folder in which all of these runs work. */
let root: string;
beforeAll(async () => {
  at = await sharedKernel();
  root = join(dirname(at.home), "tree");
  mkdirSync(root);
  writeFileSync(join(root, "note.md"), "παλιό κείμενο");
});
afterEach(closeReplays);
afterEach(closePlaces);
afterAll(closeTasks);

const says_ = (words: string) => says(text(words));

async function newSession(): Promise<string> {
  const { session_id } = await at.system.call("ledger.session_create", {
    surface: "tui",
    mode: "accept_edits",
    model_profile: "replay",
    project_id: "demo",
  });
  return session_id;
}

/** One task of a session. Gives what the model was asked first. */
async function task(
  session_id: string,
  run_id: string,
  goal: string,
  turns: unknown[],
  history?: History,
  context?: ContextDoor,
): Promise<string[]> {
  const project = { project_id: "demo", root, display_name: "Δοκιμή" };
  const contract = contractOf({ run_id, session_id, goal, project });
  const grant = await at.system.call("run.submit", { contract });
  const { adapter, server } = await replay("openai", turns);
  const place = await Place.hold(at, grant);
  const { receipt } = await place.run(adapter, {
    ...(history === undefined ? {} : { history }),
    ...(context === undefined ? {} : { context }),
  });
  await place.close();
  expect(receipt.terminal_state).toBe("succeeded");
  const asked = server.player.requests[0]?.request.messages ?? [];
  return asked.filter(({ role }) => role !== "system").map((message) => message.text);
}

const idOf = (tree: SessionTree, run: string, role: string): string => {
  const node = tree.nodes.find((one) => one.run_id === run && one.entry.role === role);
  if (node === undefined) throw new Error(`${run} has no ${role}`);
  return node.entry.entry_id;
};

describe("a session", () => {
  it("goes on from any entry, and what came after stays as another branch", async () => {
    const trees = new SessionTrees(at.system);
    const session = await newSession();
    await task(session, "run-t1", "Πρώτη δουλειά", [
      calls(call("r1", "read"), args({ path: "note.md" })),
      says_("Τη διάβασα."),
    ]);
    const first = await trees.read(session);
    const end = first.last?.entry.entry_id ?? "";
    expect(first.path(end).map(({ entry }) => entry.role)).toEqual([
      "user",
      "assistant",
      "tool",
      "assistant",
    ]);

    const asked = await task(
      session,
      "run-t2",
      "Second task",
      [says_("δεύτερη απάντηση")],
      await trees.goTo(first, end),
    );
    expect(asked[0]).toBe("Πρώτη δουλειά");
    expect(asked.slice(-2)).toEqual(["Τη διάβασα.", "Second task"]);

    // Back to the end of the first task, and another way from there.
    const second = await trees.read(session);
    const other = await task(
      session,
      "run-t3",
      "Άλλος δρόμος",
      [says_("ok")],
      await trees.goTo(second, end),
    );
    expect(other).not.toContain("Second task");
    const tree = await trees.read(session);
    expect(tree.after(end).map(({ run_id }) => run_id)).toEqual(["run-t2", "run-t3"]);
    expect(tree.leaves).toHaveLength(2);
    expect(tree.nodes.slice(0, second.nodes.length)).toEqual(second.nodes);
    // Turns are counted on along a branch.
    const turns = tree.path(idOf(tree, "run-t3", "assistant")).map((node) => node.entry.turn_index);
    expect(turns).toEqual([...turns].sort((a, b) => a - b));
    // A session has one snapshot for each turn, so two branches must not count the same ones.
    const turnsOf = (run: string) =>
      tree.nodes
        .filter(({ run_id, entry }) => run_id === run && entry.role === "assistant")
        .map(({ entry }) => entry.turn_index);
    expect(turnsOf("run-t2").length).toBeGreaterThan(0);
    expect(turnsOf("run-t3").filter((turn) => turnsOf("run-t2").includes(turn))).toEqual([]);
  });

  it("carries a short summary of the branch that is left", async () => {
    const trees = new SessionTrees(at.system);
    const session = await newSession();
    await task(session, "run-s1", "Αρχή", [says_("εντάξει")]);
    const start = (await trees.read(session)).last?.entry.entry_id ?? "";
    await task(
      session,
      "run-s2",
      "Λάθος δρόμος",
      [says_("δεν έγινε")],
      await trees.goTo(await trees.read(session), start),
    );
    const tree = await trees.read(session);
    const left = tree.between(idOf(tree, "run-s2", "assistant"), start);
    expect(left.map(({ run_id }) => run_id)).toEqual(["run-s2", "run-s2"]);
    const back = await trees.goTo(tree, start, "Ο πρώτος τρόπος απέτυχε: no such API.");
    const asked = await task(session, "run-s3", "Ξανά", [says_("ok")], back);
    expect(asked).toHaveLength(4);
    expect(asked[2]).toContain("on the branch that was left:\nΟ πρώτος τρόπος απέτυχε");
    expect(asked.join()).not.toContain("Λάθος δρόμος");
    const after = await trees.read(session);
    expect(after.get(back.entry).entry).toMatchObject({ role: "summary", parent_entry_id: start });
    await expect(trees.goTo(after, start, " ")).rejects.toMatchObject({
      code: "ERR_SUMMARY_INVALID",
    });
    await expect(trees.goTo(after, "entry-none")).rejects.toMatchObject({ code: "ERR_NOT_FOUND" });
  });

  it("can be left in the middle of a batch of calls", async () => {
    const trees = new SessionTrees(at.system);
    const session = await newSession();
    await task(session, "run-m1", "Διάβασε", [
      calls(call("r1", "read"), args({ path: "note.md" })),
      says_("ok"),
    ]);
    const tree = await trees.read(session);
    const { messages } = await trees.goTo(tree, idOf(tree, "run-m1", "assistant"));
    expect(messages.map(({ role }) => role)).toEqual(["user", "assistant", "toolResult"]);
    expect(messages[2]).toMatchObject({ isError: true });
  });
});

describe("a conversation in the form that its model had", () => {
  const wordsOf = (history: History | null) =>
    history?.messages.flatMap(({ role, content }) =>
      role === "system" ? [] : [typeof content === "string" ? content : JSON.stringify(content)],
    );
  // stands in: the compaction, which the runtime does not know. Before its second request the run gets a short word for everything before it.
  const shorter: ContextDoor = async ({ turn, messages }) =>
    turn < 2 ? null : [...messages.slice(0, 1), { role: "user", content: "ΣΥΝΤΟΜΑ", timestamp: 1 }];
  const reads = () => [calls(call("r1", "read"), args({ path: "note.md" })), says_("Τη διάβασα.")];

  it("has the short word and what came after it, also words that no run has written, and the entries have everything", async () => {
    const trees = new SessionTrees(at.system);
    const session = await newSession();
    await task(session, "run-k1", "Διάβασε", reads(), undefined, shorter);
    const tree = await trees.read(session);
    const end = tree.last?.entry.entry_id ?? "";
    const kept = await trees.asSent(tree, end);
    expect(wordsOf(kept)?.[0]).toBe("ΣΥΝΤΟΜΑ");
    expect(wordsOf(kept)).toHaveLength(2);
    expect(wordsOf(kept)?.[1]).toContain("Τη διάβασα.");
    expect(kept).toMatchObject({ entry: end, turn: (await trees.goTo(tree, end)).turn });
    expect(wordsOf(await trees.goTo(tree, end))?.[0]).toBe("Διάβασε");

    await at.system.call("ledger.append_entry", {
      ...{ session_id: session, parent_entry_id: end, turn_index: 2, project_id: "demo" },
      ...{ role: "program", body: "Ο χρήστης έτρεξε ls." },
    });
    const longer = await trees.read(session);
    const since = await trees.asSent(longer, longer.last?.entry.entry_id ?? "");
    expect(wordsOf(since)?.at(-1)).toBe("Ο χρήστης έτρεξε ls.");
    expect(wordsOf(since)?.[0]).toBe("ΣΥΝΤΟΜΑ");

    // The next run begins with it, and says so for the one after it.
    await task(session, "run-k2", "Συνέχισε", [says_("ναι")], since ?? undefined);
    const next = await trees.read(session);
    const words = wordsOf(await trees.asSent(next, next.last?.entry.entry_id ?? ""));
    expect(words?.slice(0, 1)).toEqual(["ΣΥΝΤΟΜΑ"]);
    expect(words?.at(-2)).toBe("Συνέχισε");
  });

  it("is not said for a place in the middle of a run, nor when the record of the run is of another way", async () => {
    const trees = new SessionTrees(at.system);
    const session = await newSession();
    await task(session, "run-l1", "Διάβασε", reads(), undefined, shorter);
    const tree = await trees.read(session);
    expect(await trees.asSent(tree, idOf(tree, "run-l1", "tool"))).toBeNull();
    // A run that has given its conversation no other form.
    const plain = await newSession();
    await task(plain, "run-l2", "Διάβασε", reads());
    const other = await trees.read(plain);
    expect(await trees.asSent(other, other.last?.entry.entry_id ?? "")).toBeNull();
    expect(await trees.asSent(other, idOf(other, "run-l2", "user"))).toBeNull();
  });

  it("is not said when another run has written between the words of this one", async () => {
    const trees = new SessionTrees(at.system);
    const session = await newSession();
    await task(session, "run-n1", "Διάβασε", reads(), undefined, shorter);
    const tree = await trees.read(session);
    const [first, ...rest] = tree.nodes;
    if (first === undefined) throw new Error("the run has written nothing");
    // stands in: the entries of a team whose agents write in one conversation, which a test of one run cannot make.
    const mixed = new SessionTree(
      session,
      [first, { ...(rest[0] ?? first), run_id: "run-other" }, ...rest.slice(1)],
      [],
    );
    expect(await trees.asSent(mixed, tree.last?.entry.entry_id ?? "")).toBeNull();
    const cut = new SessionTree(session, [{ ...first, run_id: "run-other" }, ...rest], []);
    expect(await trees.asSent(cut, tree.last?.entry.entry_id ?? "")).toBeNull();
  });
});

describe("a fork", () => {
  it("has the way to its entry, a fork of it too, and the first session does not change", async () => {
    const trees = new SessionTrees(at.system);
    const session = await newSession();
    await task(session, "run-f1", "Ρίζα", [says_("ένα")]);
    const root = await trees.read(session);
    const start = root.last?.entry.entry_id ?? "";
    await task(
      session,
      "run-f2",
      "Not for the fork",
      [says_("δύο")],
      await trees.goTo(root, start),
    );
    const before = await trees.read(session);

    const one = await trees.fork(before, start);
    const asked = await task(one.sessionId, "run-f3", "Στο fork", [says_("τρία")], one.history);
    expect(asked).toEqual(["Ρίζα", "ένα", "Στο fork"]);

    const tree = await trees.read(one.sessionId);
    const two = await trees.fork(tree, tree.last?.entry.entry_id ?? "");
    const deeper = await task(two.sessionId, "run-f4", "Βαθύτερα", [says_("τέσσερα")], two.history);
    expect(deeper).toEqual(["Ρίζα", "ένα", "Στο fork", "τρία", "Βαθύτερα"]);
    const { parent_session_id } = await at.system.call("ledger.session_get", {
      session_id: two.sessionId,
    });
    expect(parent_session_id).toBe(one.sessionId);
    expect((await trees.read(session)).nodes).toEqual(before.nodes);
  });

  it("gets no approval of the first session", async () => {
    const trees = new SessionTrees(at.system);
    const session = await newSession();
    writeFileSync(join(root, "a"), "κείμενο");
    const contract = contractOf({
      run_id: "run-g1",
      session_id: session,
      project: { project_id: "demo", root, display_name: "Δοκιμή" },
      mode: "ask",
      tool_classes: ["read", "shell"],
    });
    const { run } = await at.system.call("run.submit", { contract });
    await at.system.call("ledger.append_entry", {
      session_id: session,
      turn_index: 0,
      role: "user",
      body: "αντέγραψέ το",
      project_id: "demo",
    });
    const request = {
      permission: "process_exec",
      tool_class: "shell",
      command: { shell: "cp a b" },
    } as const;
    const { approval } = await at.system.call("trust.approval_create", {
      run_id: "run-g1",
      lease_epoch: run.lease_epoch,
      request,
    });
    await at.owner.call("trust.approval_resolve", {
      approval_id: approval.approval_id,
      decision: "approved",
      decided_by: { kind: "owner", id: "owner" },
      decided_by_surface: "tui",
      decision_revision: 0,
      decided_utc: "2026-12-23T10:00:00.000Z",
    });

    const tree = await trees.read(session);
    const fork = await trees.fork(tree, tree.last?.entry.entry_id ?? "");
    const own = { ...contract, run_id: "run-g2", session_id: fork.sessionId };
    const inFork = await at.system.call("run.submit", { contract: own });
    const useOf = (approval_id?: string) =>
      at.system.call("trust.run_sandboxed", {
        command_id: `cmd-${approval_id ?? "none"}`,
        run_id: "run-g2",
        lease_epoch: inFork.run.lease_epoch,
        request,
        ...(approval_id === undefined ? {} : { approval_id }),
      });
    await expect(useOf()).rejects.toMatchObject({ code: "ERR_APPROVAL_REQUIRED" });
    await expect(useOf(approval.approval_id)).rejects.toMatchObject({
      code: expect.stringMatching(/^ERR_APPROVAL_/),
    });
    expect(existsSync(join(root, "b"))).toBe(false);
  });
});
