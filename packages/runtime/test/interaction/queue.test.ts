/** Messages that wait for a session, with the real kernel (plan 7.6 "Steer", "Queue"): kept, in order, once, also over a restart. */
import { KernelClient } from "@harness/protocol";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import {
  killKernel,
  removeHomes,
  startKernel,
} from "../../../protocol/test/client/support/real-kernel.ts";
import {
  MAX_MESSAGE_CHARS,
  type SessionMessage,
  SessionMessages,
} from "../../src/interaction/messages.ts";
import { type NextTask, runOf, SessionQueue } from "../../src/interaction/queue.ts";
import { KernelRunStore, type RunGrant } from "../../src/kernel/kernel-store.ts";
import type { TaskContract } from "../../src/loop/ports.ts";
import { type RunDeps, runTask } from "../../src/loop/run-task.ts";
import { type KernelHome, kernelHome, submit, takeOver } from "../support/kernel-run.ts";
import { args, call, calls, closeReplays, replay, says, text } from "../support/replay.ts";
import { allowAll, contractOf, passes, World } from "../support/task.ts";

const SLOW = 90_000;
let at: KernelHome;

beforeAll(async () => {
  at = await kernelHome();
});
afterEach(closeReplays);
afterAll(async () => {
  at.system.close();
  at.owner.close();
  await killKernel(at.kernel);
  await removeHomes();
});

/** The kernel dies and comes back with the same home, as after a crash of the machine. */
async function restart(): Promise<void> {
  at.system.close();
  at.owner.close();
  await killKernel(at.kernel);
  const kernel = await startKernel(at.home);
  const system = await KernelClient.connect({ appHome: at.home, as: "system" });
  const owner = await KernelClient.connect({ appHome: at.home, as: "owner" });
  at = { home: at.home, kernel, system, owner };
}

const done = says(text("Έτοιμο"));

async function work(
  contract: TaskContract,
  grant: RunGrant,
  turns: unknown[],
  extra: Partial<RunDeps> = {},
) {
  const store = await KernelRunStore.connect({ appHome: at.home, grant });
  const { adapter, bodies } = await replay("openai", turns);
  const result = await runTask(contract, {
    provider: adapter,
    modelId: "replay-model",
    systemPrompt: "Είσαι βοηθός.",
    host: new World(),
    gate: allowAll,
    checks: passes,
    store,
    projectExists: async () => true,
    ...extra,
  });
  await store.close();
  return { ...result, bodies };
}

const contractFor = (sessionId: string) => (message: SessionMessage, runId: string) =>
  contractOf({ run_id: runId, session_id: sessionId, goal: message.text });

/** The words that a session has from people, in the order in which they came. */
async function said(sessionId: string, role = "steer"): Promise<string[]> {
  const page = { session_id: sessionId, after: 0, limit: 1000 };
  const { nodes } = await at.system.call("ledger.session_entries", page);
  const texts: string[] = [];
  for (const { entry } of nodes.filter((node) => node.entry.role === role)) {
    const blob = { sha256: entry.content_sha256, project_id: "demo" };
    const { data_hex } = await at.system.call("store.get_blob", blob);
    texts.push(Buffer.from(data_hex, "hex").toString("utf8"));
  }
  return texts;
}

describe("a steering message", () => {
  it("goes through the kernel to the run that works, and leaves the line with its event", async () => {
    const { contract, grant } = await submit(at.system, "run-steer");
    const messages = new SessionMessages(at.system, contract.session_id);
    const world = new World();
    world.acts.set("read", async (planned) => {
      const sent = await messages.steer("run-steer", "πρώτα αυτό", "key-1");
      expect(sent.kind).toBe("steer");
      // The surface was not sure and sends it again.
      expect(await messages.steer("run-steer", "πρώτα αυτό", "key-1")).toEqual(sent);
      await messages.steer("run-steer", "then that", "key-2");
      return world.act(planned);
    });
    const { receipt, bodies } = await work(
      contract,
      grant,
      [calls(call("r1", "read"), args({ path: "note.md" })), done],
      { host: world, inbox: messages.inboxOf("run-steer") },
    );
    expect(receipt.terminal_state).toBe("succeeded");
    expect(bodies[1]).toMatch(/πρώτα αυτό.*then that/s);
    expect(await said(contract.session_id)).toEqual(["πρώτα αυτό", "then that"]);
    expect(await messages.waiting()).toEqual([]);
  });

  it("is only for its own run and session, and has words", async () => {
    const { contract } = await submit(at.system, "run-own");
    const messages = new SessionMessages(at.system, contract.session_id);
    await expect(messages.steer("run-steer", "x")).rejects.toMatchObject({ code: "ERR_NOT_FOUND" });
    await expect(messages.queue(" \n")).rejects.toMatchObject({ code: "ERR_MESSAGE_EMPTY" });
    await expect(messages.queue("α".repeat(MAX_MESSAGE_CHARS + 1))).rejects.toMatchObject({
      code: "ERR_MESSAGE_TOO_LONG",
    });
    await messages.steer("run-own", "για αυτό");
    expect(await messages.inboxOf("run-other")()).toEqual([]);
    expect(await messages.inboxOf("run-own")()).toMatchObject([{ text: "για αυτό", holds: true }]);
  });
});

describe("a steering message for a run that somebody else took over", () => {
  it(
    "comes to the new worker, and the old one cannot take it",
    async () => {
      const { contract, grant } = await submit(at.system, "run-moved");
      const old = await KernelRunStore.connect({ appHome: at.home, grant });
      const messages = new SessionMessages(at.system, contract.session_id);
      const { id } = await messages.steer("run-moved", "για όποιον δουλεύει");
      await old.close();
      const taken = await takeOver(at.system, "run-moved");

      const late = await KernelRunStore.connect({ appHome: at.home, grant });
      const delivered = late.append({
        type: "status",
        payload: { phase: "input" },
        message: { content: "{}", delivers: id },
      });
      await expect(delivered).rejects.toMatchObject({ code: "ERR_STALE_LEASE" });
      await late.close();
      expect(await messages.waiting()).toMatchObject([{ id }]);

      const { bodies } = await work(contract, taken, [done], {
        inbox: messages.inboxOf("run-moved"),
      });
      expect(bodies[0]).toContain("για όποιον δουλεύει");
      expect(await said(contract.session_id)).toEqual(["για όποιον δουλεύει"]);
      expect(await messages.waiting()).toEqual([]);
    },
    SLOW,
  );
});

describe("the queue", () => {
  it(
    "waits until the task ends, begins one task for each message, and outlives the kernel",
    async () => {
      const { contract } = await submit(at.system, "run-first");
      const session = contract.session_id;
      const messages = () => new SessionMessages(at.system, session);
      const queue = () => new SessionQueue(at.system, session);
      const first = await messages().queue("Μετά γράψε τα tests.");
      await messages().queue("Then update the README.");
      expect(await queue().startNext(contractFor(session))).toBeNull();

      await restart();
      expect(await queue().startNext(contractFor(session))).toBeNull();
      const grant = await takeOver(at.system, "run-first");
      // Words that come too late for this run, whose worker does not look for them any more.
      await messages().steer("run-first", "άργησα", "late");
      expect((await work(contract, grant, [done])).receipt.terminal_state).toBe("succeeded");
      expect((await queue().waiting()).map(({ text: words }) => words)).toEqual([
        "Μετά γράψε τα tests.",
        "Then update the README.",
        "άργησα",
      ]);

      const next = (await queue().startNext(contractFor(session))) as NextTask;
      expect(next.message.id).toBe(first.id);
      expect(next.contract.run_id).toBe(runOf(next.message));

      // Whoever began it stops before the first words, and the kernel too. The same message has the same run.
      await restart();
      const again = (await queue().startNext(contractFor(session))) as NextTask;
      expect(again).toMatchObject({ message: next.message, grant: null });
      expect(again.contract.run_id).toBe(next.contract.run_id);
      const taken = await takeOver(at.system, again.contract.run_id);
      await work(again.contract, taken, [done], { goalMessage: again.message.id });

      for (const words of ["Then update the README.", "άργησα"]) {
        const {
          message,
          contract: of,
          grant: own,
        } = (await queue().startNext(contractFor(session))) as NextTask;
        expect(message.text).toBe(words);
        const { bodies } = await work(of, own as RunGrant, [done], { goalMessage: message.id });
        expect(bodies[0]).toContain(words);
      }
      expect(await queue().startNext(contractFor(session))).toBeNull();
      expect(await messages().waiting()).toEqual([]);
      expect(await said(session, "user")).toEqual([
        contract.goal,
        "Μετά γράψε τα tests.",
        "Then update the README.",
        "άργησα",
      ]);
    },
    SLOW,
  );

  it("turns words for a run that has ended into queued ones", async () => {
    const { contract, grant } = await submit(at.system, "run-over");
    await work(contract, grant, [done]);
    const messages = new SessionMessages(at.system, contract.session_id);
    expect(await messages.steer("run-over", "κι άλλο")).toMatchObject({ kind: "queue" });
    const queue = new SessionQueue(at.system, contract.session_id);
    expect(await queue.waiting()).toMatchObject([{ text: "κι άλλο" }]);
  });

  it("knows the same words again, also when the run has ended between the two attempts", async () => {
    const { contract, grant } = await submit(at.system, "run-twice");
    const messages = new SessionMessages(at.system, contract.session_id);
    const queue = new SessionQueue(at.system, contract.session_id);
    const read = await messages.steer("run-twice", "το διάβασε", "key-read");
    // The run delivers what is there, and does not look again after the second message.
    const inbox = messages.inboxOf("run-twice");
    const only = async () => (await inbox()).filter(({ id }) => id === read.id);
    const left = await messages.steer("run-twice", "too late", "key-left");
    await work(contract, grant, [done], { inbox: only });
    expect(await messages.steer("run-twice", "το διάβασε", "key-read")).toEqual(read);
    const again = await messages.steer("run-twice", "too late", "key-left");
    expect(again).toEqual({ id: left.id, kind: "queue" });
    expect((await queue.waiting()).map(({ id }) => id)).toEqual([left.id]);
  });

  it("gives the next task to one of two surfaces that ask at the same moment", async () => {
    const { contract, grant } = await submit(at.system, "run-both");
    const session = contract.session_id;
    await work(contract, grant, [done]);
    await new SessionMessages(at.system, session).queue("μία φορά");
    const other = await KernelClient.connect({ appHome: at.home, as: "system" });
    // Both have seen that nothing works and that nobody has begun it, before one of them begins it.
    let seen = 0;
    let both = () => {};
    const together = new Promise<void>((open) => {
      both = open;
    });
    const begin = async (message: SessionMessage, runId: string) => {
      seen += 1;
      if (seen === 2) both();
      await together;
      return contractFor(session)(message, runId);
    };
    const [one, two] = await Promise.all(
      [at.system, other].map((kernel) => new SessionQueue(kernel, session).startNext(begin)),
    );
    other.close();
    expect([one, two].filter((next) => next?.grant != null)).toHaveLength(1);
    expect(one?.contract).toEqual(two?.contract);
    expect(one?.message).toEqual(two?.message);
  });

  it("is not blocked for ever by a message that nobody can read", async () => {
    const { contract, grant } = await submit(at.system, "run-damaged");
    const session = contract.session_id;
    await work(contract, grant, [done]);
    const { outbox } = await at.system.call("ledger.outbox_enqueue", {
      target: `session/${session}`,
      key: "damaged",
      payload: { kind: "της επόμενης έκδοσης" },
      next_retry_utc: "2026-12-23T10:00:00.000Z",
    });
    const messages = new SessionMessages(at.system, session);
    await messages.queue("μετά από αυτό");
    await expect(messages.waiting()).rejects.toMatchObject({
      code: "ERR_MESSAGE_DAMAGED",
      message: expect.stringContaining(outbox.outbox_id),
    });
    expect(await messages.withdraw(outbox.outbox_id)).toBe(true);
    expect(await messages.waiting()).toMatchObject([{ text: "μετά από αυτό" }]);
  });

  it("does nothing for a message that was taken back, before or after its run began", async () => {
    const { contract, grant } = await submit(at.system, "run-back");
    const session = contract.session_id;
    await work(contract, grant, [done]);
    const messages = new SessionMessages(at.system, session);
    const queue = new SessionQueue(at.system, session);
    const { id } = await messages.queue("λάθος");
    expect(await messages.withdraw(id)).toBe(true);
    expect(await messages.withdraw(id)).toBe(false);
    expect(await queue.startNext(contractFor(session))).toBeNull();

    await messages.queue("λάθος πάλι");
    const next = (await queue.startNext(contractFor(session))) as NextTask;
    expect(await messages.withdraw(next.message.id)).toBe(true);
    const { receipt, bodies } = await work(next.contract, next.grant as RunGrant, [done], {
      goalMessage: next.message.id,
    });
    expect(bodies).toEqual([]);
    expect(receipt).toMatchObject({
      terminal_state: "cancelled",
      state_reason: "message_withdrawn",
    });
    expect(await said(session, "user")).toEqual([contract.goal]);
  });
});
