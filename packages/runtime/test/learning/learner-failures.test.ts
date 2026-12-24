/** What is left when a lesson breaks off in the middle, in the real kernel: nothing, and the next try works. */
import { chmod, mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { KernelClient } from "@harness/protocol";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { killKernel, startKernel } from "../../../protocol/test/client/support/real-kernel.ts";
import { stage } from "../../src/learning/candidate.ts";
import type { Draft } from "../../src/learning/draft.ts";
import type { Act } from "../../src/learning/history.ts";
import type { Learned } from "../../src/learning/learned.ts";
import { RULE_FILE, SKILL_FILE } from "../../src/learning/shelf.ts";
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
const corrected = (project: string, words?: string) => correctedIn(at, project, words);
const rulesOf = (project: string) => rulesIn(at, project);
/** No proposal, and nothing in the store. */
const nothingIn = async (learned: Learned, project: string) => {
  expect(learned.proposal).toBeNull();
  expect(await rulesOf(project)).toEqual([]);
};

beforeAll(async () => {
  at = await kernelHome();
  await switches(at, true);
});
afterEach(closeReplays);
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
    // The program ends in the moment in which the candidate goes to the store: its folder stays, with half of a file.
    let left = "";
    const call = async (method: "guards.acquire_lock", params: never, options: never) => {
      if ((method as string) !== "store.stage_candidate") {
        return at.system.call(method, params, options);
      }
      left = (params as { candidate: string }).candidate;
      throw Object.assign(new Error("gone"), { code: "ERR_GONE" });
    };
    const system = { call } as unknown as KernelClient;
    const first = await learnerFor(at, "half", pnpm, { system }).learner.watch(talk, never);
    expect(first).toMatchObject({ code: "learning_failed", error: "ERR_GONE" });
    expect(await rulesOf("half")).toEqual([]);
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
    const talk = await corrected("release");
    const call = async (method: "guards.release_lock", params: never, options: never) => {
      const done = await at.system.call(method, params, options);
      if (method === "guards.release_lock") throw new Error("the answer was lost");
      return done;
    };
    const system = { call } as unknown as KernelClient;
    const { learner } = learnerFor(at, "release", pnpm, { system });
    expect(await learner.watch(talk, never)).toMatchObject({ code: "proposed", error: null });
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
