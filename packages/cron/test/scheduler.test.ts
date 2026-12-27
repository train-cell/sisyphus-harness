import {
  existsSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Worker } from "../src/worker.ts";
import { Worktrees } from "../src/worktrees.ts";
import { Lab, remind, taskText } from "./support/lab.ts";
import { makeRepo } from "./support/repo.ts";
import { HOUR, live, look, MINUTE } from "./support/steps.ts";

let lab: Lab;
afterEach(() => lab.close());

const open = async (start: string): Promise<void> => {
  lab = await Lab.open(start);
};

describe("a planned moment", () => {
  it("runs once, however often the scheduler wakes up or starts again", async () => {
    await open("2026-12-23T09:58:00Z");
    const job = await lab.job({ name: "κάθε ώρα" });
    const first = lab.scheduler();
    await look(first);
    expect(await lab.rows(job)).toEqual([]);
    lab.clock.advance(2 * MINUTE + 1);
    await Promise.all([first.tick(), first.tick()]);
    await look(first);
    await first.stop();
    const second = lab.scheduler();
    await look(second);
    expect(await lab.rows(job)).toEqual(["10:00 succeeded"]);
    expect(lab.started.map((work) => work.contract.goal)).toEqual(["succeed"]);
    const [execution] = await lab.history(job);
    expect(execution).toMatchObject({ tokens_used: 60, delivery_status: "not_requested" });
    expect((await lab.read(job)).next_run_utc).toBe("2026-12-23T11:00:00.000Z");
  });

  it("gives the worker its model, its limits and no way to start jobs", async () => {
    await open("2026-12-23T09:59:59Z");
    await lab.job({ name: "daily" });
    const scheduler = lab.scheduler();
    lab.clock.advance(1000);
    await look(scheduler);
    const [work] = lab.started;
    expect(work).toMatchObject({ format: "cron_work/1", model_profile: "small", worktree: null });
    expect(work?.contract).toMatchObject({
      caps: { max_tokens: 1000, max_cost_usd: 0, max_wall_ms: 30 * MINUTE },
      deadline_utc: "2026-12-23T10:30:00.000Z",
      tool_classes: ["read"],
    });
  });

  it("belongs to one of two schedulers, and the other takes over when that one is gone", async () => {
    await open("2026-12-23T09:59:00Z");
    const job = await lab.job({ name: "hourly" });
    const one = lab.scheduler();
    const other = lab.scheduler();
    await look(one);
    lab.clock.advance(MINUTE);
    const standings = await Promise.all([other.tick(), one.tick(), other.tick()]);
    expect(standings).toEqual(["standby", "working", "standby"]);
    await one.settled();
    await lab.kill(one);
    lab.clock.advance(HOUR);
    await vi.waitFor(async () => expect(await other.tick()).toBe("working"), 60_000);
    await other.settled();
    expect(await lab.rows(job)).toEqual(["10:00 succeeded", "11:00 succeeded"]);
  });
});

describe("a computer that slept", () => {
  it("handles the missed moments of eight hours by the policy of each job", async () => {
    await open("2026-12-22T22:30:00Z");
    const skip = await lab.job({ name: "παράλειψη", policy: "skip", channel: "chat-1" });
    const once = await lab.job({ name: "μία φορά", policy: "run_once", channel: "chat-1" });
    const all = await lab.job({ name: "όλες", policy: "run_all", channel: "chat-1" });
    const scheduler = lab.scheduler({ catchUp: 3, atOnce: 10 });
    await look(scheduler);
    lab.clock.sleep(8 * HOUR);
    await look(scheduler);
    for (let runs = 0; runs < 4; runs += 1) await look(scheduler);
    expect(await lab.rows(skip)).toEqual(["06:00 skipped_missed"]);
    expect(await lab.rows(once)).toEqual(["06:00 succeeded"]);
    expect(await lab.rows(all)).toEqual([
      "03:00 skipped_missed",
      "04:00 succeeded",
      "05:00 succeeded",
      "06:00 succeeded",
    ]);
    const [row] = await lab.history(skip);
    expect(row?.summary).toEqual({
      missed: 8,
      from: "2026-12-22T23:00:00.000Z",
      to: "2026-12-23T06:00:00.000Z",
      why: "off",
    });
    const messages = lab.outbox().map((message) => String(message.payload.text));
    expect(messages.filter((text) => text.startsWith("Όσο το σύστημα δεν έτρεχε"))).toEqual([
      [
        "Όσο το σύστημα δεν έτρεχε, παραλείφθηκαν:",
        "- «όλες»: 5 φορές. Επόμενη: 2026-12-23 04:00",
        "- «παράλειψη»: 8 φορές. Επόμενη: 2026-12-23 07:00",
      ].join("\n"),
    ]);
    expect(messages).toContain("έτοιμο\nΑυτή η εκτέλεση καλύπτει 8 ώρες που χάθηκαν.");
    for (const job of [skip, once, all]) {
      expect((await lab.read(job)).next_run_utc).toBe("2026-12-23T07:00:00.000Z");
    }
  });

  it("with a scheduler that starts anew decides the same", async () => {
    await open("2026-12-22T22:30:00Z");
    const job = await lab.job({ name: "once", policy: "run_once" });
    lab.clock.sleep(8 * HOUR);
    await look(lab.scheduler());
    expect(await lab.rows(job)).toEqual(["06:00 succeeded"]);
  });
});

describe("a clock that jumps", () => {
  it("back repeats nothing, and a moment that had no run comes", async () => {
    await open("2026-12-23T09:59:30Z");
    const job = await lab.job({ name: "hourly" });
    const scheduler = lab.scheduler();
    await live(lab, scheduler, 1);
    lab.clock.set("2026-12-23T08:30:00Z");
    for (let half = 0; half < 5; half += 1) {
      await look(scheduler);
      lab.clock.advance(30 * MINUTE);
    }
    // 10:00 came a second time, and it keeps its one run. 09:00 came for the first time.
    expect(lab.started).toHaveLength(2);
    expect(await lab.rows(job)).toEqual(["09:00 succeeded", "10:00 succeeded"]);
    lab.clock.set("2026-12-23T11:00:01Z");
    await look(scheduler);
    expect(await lab.rows(job)).toEqual(["09:00 succeeded", "10:00 succeeded", "11:00 succeeded"]);
  });

  it("forward has missed moments", async () => {
    await open("2026-12-23T09:30:00Z");
    const job = await lab.job({ name: "hourly", policy: "skip" });
    const scheduler = lab.scheduler();
    await look(scheduler);
    lab.clock.set("2026-12-23T15:30:00Z");
    await look(scheduler);
    expect(await lab.rows(job)).toEqual(["15:00 skipped_missed"]);
  });

  it("in the two nights of the year gives one run each", async () => {
    await open("2026-03-28T12:00:00Z");
    const job = await lab.job({
      name: "νύχτα",
      trigger: "30 3 * * *",
      timezone: "Europe/Athens",
      does: remind("ώρα για αντίγραφο"),
    });
    const scheduler = lab.scheduler();
    await look(scheduler);
    const night = async (from: string) => {
      lab.clock.set(from);
      await live(lab, scheduler, 6 * 60, 5);
    };
    await night("2026-03-28T22:59:00Z");
    lab.clock.set("2026-10-24T00:29:00Z");
    await live(lab, scheduler, 5);
    await night("2026-10-24T22:59:00Z");
    const rows = (await lab.history(job)).map((row) => `${row.scheduled_utc} ${row.status}`);
    expect(rows.filter((row) => row.endsWith("succeeded")).reverse()).toEqual([
      "2026-03-29T01:00:00.000Z succeeded",
      "2026-10-24T00:30:00.000Z succeeded",
      "2026-10-25T00:30:00.000Z succeeded",
    ]);
  });
});

describe("a year", () => {
  it("of a daily job in Athens has 365 runs, with the real kernel, in seconds", async () => {
    await open("2025-12-31T23:00:00Z");
    const job = await lab.job({
      name: "κάθε νύχτα",
      trigger: "30 3 * * *",
      timezone: "Europe/Athens",
      does: remind("μέρα"),
    });
    const scheduler = lab.scheduler();
    const start = performance.now();
    for (let day = 0; day < 365; day += 1) {
      // The scheduler looks shortly before the moment and right after it.
      const { next_run_utc } = await lab.read(job);
      lab.clock.set(new Date(Date.parse(next_run_utc ?? "") + 2000).toISOString());
      await look(scheduler);
    }
    const took = performance.now() - start;
    const history = await lab.history(job);
    expect(history).toHaveLength(365);
    expect(new Set(history.map((row) => row.scheduled_utc.slice(0, 10))).size).toBe(365);
    expect(history.every((row) => row.status === "succeeded")).toBe(true);
    // Alone it needs less than ten seconds. The limit leaves room for a computer that is busy with other things.
    expect(took).toBeLessThan(60_000);
  });
});

describe("a job that fails", () => {
  it("five times in a row is paused, and the person reads how to go on", async () => {
    await open("2026-12-23T09:59:00Z");
    const job = await lab.job({ name: "σπασμένη", channel: "chat-1", does: taskText("fail") });
    const scheduler = lab.scheduler();
    await live(lab, scheduler, 1);
    for (let hours = 0; hours < 6; hours += 1) await live(lab, scheduler, 60, 60);
    expect(await lab.rows(job)).toHaveLength(5);
    expect(await lab.read(job)).toMatchObject({ enabled: false, consecutive_failures: 5 });
    const messages = lab.outbox();
    expect(messages.map((message) => message.payload.kind)).toEqual([
      ...Array(5).fill("cron_result"),
      "cron_paused",
    ]);
    expect(messages.at(-1)?.payload.text).toContain("πάτα «Συνέχεια»");
    expect(new Set(messages.map((message) => message.key)).size).toBe(6);
  });

  it("because its program died says so, and nobody knows its tokens", async () => {
    await open("2026-12-23T09:59:00Z");
    const job = await lab.job({ name: "dies", does: taskText("die") });
    await live(lab, lab.scheduler(), 1);
    const [row] = await lab.history(job);
    expect(row).toMatchObject({
      status: "failed",
      tokens_used: null,
      summary: {
        reason: "worker_ended",
        text: 'The job "dies" did not finish: its program stopped.',
      },
    });
    // Its run does not stay open.
    expect(await lab.states()).toEqual(["cancelled"]);
  });

  it("to end in time is stopped", async () => {
    await open("2026-12-23T09:59:00Z");
    const job = await lab.job({ name: "endless", does: taskText("work") });
    const scheduler = lab.scheduler();
    lab.clock.advance(MINUTE);
    await scheduler.tick();
    lab.clock.advance(29 * MINUTE);
    await scheduler.tick();
    expect(scheduler.running).toHaveLength(1);
    lab.clock.advance(MINUTE);
    await scheduler.tick();
    await scheduler.settled();
    const [row] = await lab.history(job);
    expect(row).toMatchObject({ status: "failed", summary: { reason: "deadline" } });
  });

  it("does not count when a person cancels it", async () => {
    await open("2026-12-23T09:59:00Z");
    const job = await lab.job({ name: "cancelled", does: taskText("work") });
    const scheduler = lab.scheduler();
    lab.clock.advance(MINUTE);
    await scheduler.tick();
    expect(scheduler.cancel(job.job_id)).toBe(true);
    await scheduler.settled();
    expect(scheduler.cancel(job.job_id)).toBe(false);
    expect(await lab.rows(job)).toEqual(["10:00 cancelled"]);
    expect((await lab.read(job)).consecutive_failures).toBe(0);
  });
});

describe("a job that is paused while it works", () => {
  it.each(["the same scheduler", "the next one"])(
    "comes to its end, is told once by %s, and begins no more",
    async (by) => {
      await open("2026-12-23T09:59:00Z");
      const job = await lab.job({ name: "long", channel: "chat-1", does: taskText("work") });
      let scheduler = lab.scheduler();
      lab.clock.advance(MINUTE);
      await scheduler.tick();
      await vi.waitFor(() => expect(lab.started).toHaveLength(1), 60_000);
      await (await lab.service()).pause(job.job_id);
      if (by === "the next one") {
        await lab.kill(scheduler);
        scheduler = lab.scheduler();
        await vi.waitFor(async () => expect(await scheduler.tick()).toBe("working"), 60_000);
      }
      await lab.finish(lab.started[0]?.contract.run_id ?? "", "succeeded");
      await scheduler.settled();
      await live(lab, scheduler, 180, 60);
      expect(await lab.rows(job)).toEqual(["10:00 succeeded"]);
      expect(await lab.read(job)).toMatchObject({ enabled: false, paused: { by: "owner" } });
      expect(lab.outbox().map(({ payload }) => payload.kind)).toEqual(["cron_result"]);
      expect(lab.started).toHaveLength(1);
      // The kernel would refuse its next time. The scheduler does not even ask, so a pause makes no trouble at each look.
      expect(lab.notices.filter(({ kind }) => kind === "problem")).toEqual([]);
    },
  );
});

describe("a job that changes files", () => {
  /** The project and the copies: outside of the app home, as the kernel wants it. */
  let place: string;
  beforeEach(() => {
    place = realpathSync(mkdtempSync(join(tmpdir(), "cron-place-")));
  });
  afterEach(() => rmSync(place, { recursive: true, force: true }));

  const project = async (write: (tree: string) => void) => {
    await open("2026-12-23T09:59:00Z");
    const root = makeRepo(place);
    const job = await lab.job({
      name: "τακτοποίηση",
      channel: "chat-1",
      does: taskText("succeed", {
        mode: "worktree",
        project: { project_id: "proj-alpha", root, display_name: "Άλφα" },
      }),
    });
    const worktrees = new Worktrees(join(place, "jobs"));
    // stands in: a program that changes files before it ends, as the worker of a real task does.
    const worker: Worker = {
      start: (work) => {
        write(work.worktree ?? "");
        return lab.worker.start(work);
      },
    };
    const scheduler = lab.scheduler({ worktrees, worker });
    await live(lab, scheduler, 1);
    const [row] = await lab.history(job);
    return { root, row, tree: worktrees.pathOf(`${row?.exec_id}.0`) };
  };

  it("keeps them as a patch for the person, and its worktree goes", async () => {
    const { root, row, tree } = await project((path) => {
      writeFileSync(join(path, "docs", "a.md"), "τακτικά\n");
    });
    expect(readFileSync(join(root, "docs", "a.md"), "utf8")).not.toContain("τακτικά");
    expect(existsSync(tree)).toBe(false);
    expect(lab.started[0]?.contract.base_revision).toMatch(/^[0-9a-f]{40}$/);
    const { changes, text } = (row as NonNullable<typeof row>).summary as {
      changes: { files: number; patch: string };
      text: string;
    };
    expect(changes.files).toBe(1);
    expect(text).toContain("Αλλαγές σε 1 αρχείο περιμένουν την έγκρισή σου.");
    const owner = await lab.owner();
    const sha256 = changes.patch.replace("evidence://", "");
    const patch = await owner.call("store.get_blob", { sha256, project_id: "cron", offset: 0 });
    expect(Buffer.from(patch.data_hex, "hex").toString("utf8")).toContain("+τακτικά");
  });

  it("too large for one message keeps its worktree, and says where", async () => {
    const { row, tree } = await project((path) => {
      writeFileSync(join(path, "docs", "big.txt"), "0123456789abcde\n".repeat(100_000));
    });
    expect(row).toMatchObject({ status: "succeeded", summary: { changes: { kept: tree } } });
    expect(existsSync(join(tree, "docs", "big.txt"))).toBe(true);
  });

  it("in a folder without git fails, and says why", async () => {
    await open("2026-12-23T09:59:00Z");
    const job = await lab.job({ name: "lost", does: taskText("succeed", { mode: "worktree" }) });
    await live(lab, lab.scheduler({ worktrees: new Worktrees(join(place, "jobs")) }), 1);
    const [row] = await lab.history(job);
    expect(row).toMatchObject({ status: "failed", summary: { reason: "worktree" } });
    expect(lab.started).toEqual([]);
  });
});

describe("somebody who asks", () => {
  it("for a run now gets it, in quiet hours too, and the schedule stays", async () => {
    await open("2026-12-24T02:00:30Z");
    const quiet = { start_local: "23:00", end_local: "07:00" };
    const job = await lab.job({ name: "hourly", quiet });
    const scheduler = lab.scheduler();
    await look(scheduler);
    const owner = await lab.owner();
    // The kernel's own clock says when it was asked for.
    const { asked_utc } = await owner.call("cron.trigger_now", { job_id: job.job_id });
    await look(scheduler);
    const now = lab.clock.now().toISOString();
    expect(await lab.history(job)).toMatchObject([
      { status: "succeeded", scheduled_utc: now, summary: { asked_utc } },
    ]);
    expect((await lab.read(job)).next_run_utc).toBe("2026-12-24T03:00:00.000Z");
  });

  it("for an event starts the jobs of that event", async () => {
    await open("2026-12-24T02:00:30Z");
    const job = await lab.job({
      name: "project",
      trigger: { kind: "event", event: "project_opened" },
    });
    const scheduler = lab.scheduler();
    await look(scheduler);
    expect(await lab.rows(job)).toEqual([]);
    const owner = await lab.owner();
    const event = { job_id: job.job_id, event: "project_opened" };
    const due = await owner.call("cron.trigger_now", event);
    lab.clock.set(due.next_run_utc ?? "");
    await look(scheduler);
    expect(await lab.history(job)).toMatchObject([{ status: "succeeded" }]);
    expect((await lab.read(job)).next_run_utc).toBeNull();
  });
});

describe("the loop", () => {
  it("looks by itself, and at once when somebody wakes it", async () => {
    await open("2026-12-23T09:59:00Z");
    const job = await lab.job({ name: "hourly" });
    const scheduler = lab.scheduler({ lookEveryMs: 60_000 });
    scheduler.start();
    scheduler.start();
    await vi.waitFor(async () => expect(await scheduler.tick()).toBe("working"), 60_000);
    lab.clock.advance(MINUTE);
    scheduler.wake();
    await vi.waitFor(async () => expect(await lab.rows(job)).toEqual(["10:00 succeeded"]), 60_000);
    await scheduler.stop();
    lab.clock.advance(HOUR);
    scheduler.wake();
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(await lab.rows(job)).toHaveLength(1);
  });

  it("looks at the planned moment, and does not wait for its next round", async () => {
    await open("2026-12-23T09:59:59.700Z");
    const job = await lab.job({ name: "hourly" });
    const scheduler = lab.scheduler({ lookEveryMs: 60_000 });
    scheduler.start();
    await scheduler.tick();
    lab.clock.advance(300);
    await vi.waitFor(async () => expect(await lab.rows(job)).toEqual(["10:00 succeeded"]), 60_000);
    await scheduler.stop();
  });

  it("looks again when somebody asked while it was looking", async () => {
    await open("2026-12-23T09:59:00Z");
    const job = await lab.job({ name: "hourly" });
    const scheduler = lab.scheduler({ lookEveryMs: 60_000 });
    const first = scheduler.tick();
    scheduler.start();
    scheduler.wake();
    await first;
    lab.clock.advance(MINUTE);
    await vi.waitFor(async () => expect(await lab.rows(job)).toEqual(["10:00 succeeded"]), 60_000);
    await scheduler.stop();
  });
});
