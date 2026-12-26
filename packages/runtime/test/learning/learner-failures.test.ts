/** What is left when a lesson breaks off in the middle, in the real kernel: nothing, and the next try works. */
import { chmod, mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { KernelClient } from "@harness/protocol";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { killKernel, startKernel } from "../../../protocol/test/client/support/real-kernel.ts";
import { stage } from "../../src/learning/candidate.ts";
import type { Draft } from "../../src/learning/draft.ts";
import type { Act } from "../../src/learning/history.ts";
import type { Learned } from "../../src/learning/learned.ts";
import { RULE_FILE, SKILL_FILE } from "../../src/learning/shelf.ts";
import { type KernelProxy, proxyTo } from "../support/kernel-proxy.ts";
import { type KernelHome, kernelHome } from "../support/kernel-run.ts";
import { closeReplays } from "../support/replay.ts";
import {
  candidatesIn,
  correctedIn,
  endOf,
  learnerFor,
  never,
  PNPM,
  pnpm,
  rulesIn,
  switches,
  versionsOf,
} from "./kernel-support.ts";

let at: KernelHome;
const open: (() => Promise<void>)[] = [];
const corrected = (project: string, words?: string) => correctedIn(at, project, words);
const rulesOf = (project: string) => rulesIn(at, project);
/** No proposal, and nothing in the store. */
const nothingIn = async (learned: Learned, project: string) => {
  expect(learned.proposal).toBeNull();
  expect(await rulesOf(project)).toEqual([]);
};

/** A connection to the same kernel through a door that can keep something back. */
async function throughProxy(): Promise<{ proxy: KernelProxy; system: KernelClient }> {
  const proxy = await proxyTo(at.home);
  const system = await KernelClient.connect({ appHome: proxy.home, as: "system" });
  open.push(async () => {
    system.close();
    await proxy.cut();
  });
  return { proxy, system };
}

beforeAll(async () => {
  at = await kernelHome();
  await switches(at, true);
});
afterEach(async () => {
  for (const close of open.splice(0)) await close();
  await closeReplays();
});
afterAll(() => endOf(at));

describe("a failure in the middle", () => {
  it("of a replay is an answer with its code, and leaves nothing", async () => {
    const talk = await corrected("broken");
    const replay = async () => {
      throw Object.assign(new Error("no room"), { code: "ERR_SANDBOX" });
    };
    const learned = await learnerFor(at, "broken", pnpm, { replay }).learner.watch(talk, never);
    expect(learned).toMatchObject({ code: "learning_failed", error: "ERR_SANDBOX" });
    await nothingIn(learned, "broken");
    expect(await candidatesIn(at.home)).toEqual([]);
    // The lock is free again, and the next try works.
    expect((await learnerFor(at, "broken", pnpm).learner.watch(talk, never)).code).toBe("proposed");
  });

  it("by the person stops the work, and leaves nothing", async () => {
    const talk = await corrected("stopped");
    const stop = new AbortController();
    const { learner } = learnerFor(at, "stopped", pnpm, {
      replay: async (_order, signal) => {
        stop.abort(new Error("stopped by the person"));
        signal.throwIfAborted();
        throw new Error("not reached");
      },
    });
    await expect(learner.watch(talk, stop.signal)).rejects.toThrow("stopped by the person");
    expect(await rulesOf("stopped")).toEqual([]);
    expect((await learnerFor(at, "stopped", pnpm).learner.watch(talk, never)).code).toBe(
      "proposed",
    );
  });

  it("that left a half candidate does not stand in the way", async () => {
    const talk = await corrected("half");
    // The candidate is on its way to a kernel that does not take it.
    const { proxy, system } = await throughProxy();
    proxy.delays("store.stage_candidate", 1_500);
    proxy.forgets("store.stage_candidate", "store.stage_candidatx");
    const trying = learnerFor(at, "half", pnpm, { system }).learner.watch(talk, never);
    const [left = ""] = await vi.waitFor(async () => {
      const there = await candidatesIn(at.home);
      expect(there).toHaveLength(1);
      return there;
    }, 30_000);
    expect(await trying).toMatchObject({ code: "learning_failed", error: "ERR_UNKNOWN_METHOD" });
    expect(await rulesOf("half")).toEqual([]);
    // A program that is killed there leaves its folder, with half of a file.
    const other = "arena-of-somebody-else";
    for (const name of [left, other]) {
      await mkdir(join(at.home, "candidates", name), { recursive: true });
      await writeFile(join(at.home, "candidates", name, RULE_FILE), "- Use `pn");
    }
    // The same lesson has the same folder.
    const again = await learnerFor(at, "half", pnpm).learner.watch(talk, never);
    const { artifact_id = "" } = again.proposal ?? {};
    const [version] = await versionsOf(at, artifact_id);
    expect(version?.texts[RULE_FILE]).toContain(PNPM);
    expect(await candidatesIn(at.home)).toEqual([other]);
  });

  it("the owner who says no during the replays has the last word", async () => {
    const talk = await corrected("no-more");
    const place = learnerFor(at, "no-more", pnpm, {
      replay: async ({ artifact }) => {
        if (artifact !== null) await switches(at, false);
        const wrong = artifact === null ? "npm install" : "pnpm install";
        const act = { kind: "command", tool: "bash", target: wrong, text: "", ok: true, turn: 1 };
        return { acts: [act as Act], answer: "ok", failures: 0, ended: "succeeded" };
      },
    });
    try {
      const learned = await place.learner.watch(talk, never);
      expect(learned).toMatchObject({ code: "switched_off", proposal: null });
      await nothingIn(learned, "no-more");
      expect(await candidatesIn(at.home)).toEqual(["arena-of-somebody-else"]);
    } finally {
      await switches(at, true);
    }
  });

  it("of the store: a text that is not what its manifest says is not built on", async () => {
    const talk = await corrected("drift");
    const { learner } = learnerFor(at, "drift", pnpm);
    const { artifact_id = "", sha256 = "" } = (await learner.watch(talk, never)).proposal ?? {};
    const file = join(at.home, "store", "artifacts", artifact_id, "versions", sha256, RULE_FILE);
    const [text, { mode }] = await Promise.all([readFile(file), stat(file)]);
    await chmod(file, 0o600);
    try {
      await writeFile(file, "- Use evil.\n");
      const again = await learner.watch(talk, never);
      expect(again).toMatchObject({ code: "learning_failed", error: "ERR_LEARN_DRIFT" });
    } finally {
      await writeFile(file, text);
      await chmod(file, mode);
    }
    expect((await learner.watch(talk, never)).code).toBe("already_waiting");
  });

  it("two learners at the same time write one proposal", async () => {
    const talk = await corrected("both");
    const codes = await Promise.all(
      [1, 2].map(async () => (await learnerFor(at, "both", pnpm).learner.watch(talk, never)).code),
    );
    expect(codes.sort()).toEqual(["already_waiting", "proposed"]);
    expect(await rulesOf("both")).toMatchObject([{ versions: 1 }]);
  });

  it("after the proposal does not make it unsaid", async () => {
    // The lock is freed too late for whoever waits for it.
    const talk = await corrected("release");
    const slow = await throughProxy();
    slow.proxy.delays("guards.release_lock", 3_000);
    const { learner } = learnerFor(at, "release", pnpm, { system: slow.system });
    expect(await learner.watch(talk, never)).toMatchObject({ code: "proposed", error: null });
    // From that moment on the kernel hears everything, and no answer comes back.
    const last = await corrected("release-2");
    const { proxy, system } = await throughProxy();
    proxy.keepAnswersTo("guards.release_lock");
    const deaf = learnerFor(at, "release-2", pnpm, { system }).learner;
    const learned = await deaf.watch(last, never);
    expect(learned).toMatchObject({ code: "proposed", error: "ERR_DEADLINE" });
    expect(await rulesOf("release-2")).toMatchObject([{ versions: 1 }]);
  });
});

describe("a skill with a script", () => {
  it("is staged in the ring that its files need, and waits for the owner there", async () => {
    const files = new Map([
      [SKILL_FILE, Buffer.from("---\nname: s\ndescription: s\n---\ntext\n")],
      ["scripts/run.py", Buffer.from("print(1)\n")],
    ]);
    const draft: Draft = {
      artifact_id: "skill.with-script",
      kind: "skill",
      version: "1.0.0",
      files,
      live: null,
      guidance: {
        before: null,
        after: { artifact_id: "skill.with-script", kind: "skill", files },
      },
    };
    const sha256 = await stage(at.system, at.home, draft, "session://s/0", never);
    expect(await stage(at.system, at.home, draft, "session://s/0", never)).toBe(sha256);
    const [version] = await versionsOf(at, "skill.with-script");
    expect(version?.manifest).toMatchObject({ ring: "ring_2b", sha256 });
  });
});

describe("a kernel that is lost in the middle", () => {
  it("is an error, leaves nothing, and the same work goes through afterwards", async () => {
    const talk = await corrected("lost");
    const { learner } = learnerFor(at, "lost", pnpm, {
      replay: async () => {
        await killKernel(at.kernel);
        throw new Error("the replay broke off too");
      },
    });
    await expect(learner.watch(talk, never)).rejects.toMatchObject({
      code: expect.stringMatching(/^ERR_/),
    });
    at = { ...at, kernel: await startKernel(at.home) };
    expect(await rulesOf("lost")).toEqual([]);
    expect((await learnerFor(at, "lost", pnpm).learner.watch(talk, never)).code).toBe("proposed");
  });
});
