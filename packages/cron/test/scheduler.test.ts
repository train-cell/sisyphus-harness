import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Scheduler } from "../src/scheduler.ts";
import type { Worker } from "../src/worker.ts";
import { Worktrees } from "../src/worktrees.ts";
import { Lab, remind, taskText } from "./support/lab.ts";
import { makeRepo } from "./support/repo.ts";
import { systemCall } from "./support/system.ts";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

let lab: Lab;
afterEach(() => lab.close());

const open = async (start: string): Promise<void> => {
  lab = await Lab.open(start);
};

/** One look at the clock, and everything that it started has ended. */
async function look(scheduler: Scheduler): Promise<void> {
  expect(await scheduler.tick()).toBe("working");
  await scheduler.settled();
}

/** Lets time pass in steps of a minute, as a computer that stays awake sees it. */
async function live(scheduler: Scheduler, minutes: number, step = 1): Promise<void> {
  for (let passed = 0; passed < minutes; passed += step) {
    lab.clock.advance(step * MINUTE);
    await look(scheduler);
  }
}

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
    await vi.waitFor(async () => expect(await other.tick()).toBe("working"), 5000);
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
  it("back repeats nothing, and the plan waits for its time", async () => {
    await open("2026-12-23T09:59:30Z");
    const job = await lab.job({ name: "hourly" });
    const scheduler = lab.scheduler();
    await live(scheduler, 1);
    lab.clock.set("2026-12-23T08:30:00Z");
    for (let half = 0; half < 5; half += 1) {
      await look(scheduler);
      lab.clock.advance(30 * MINUTE);
    }
    expect(await lab.rows(job)).toEqual(["10:00 succeeded"]);
    lab.clock.set("2026-12-23T11:00:01Z");
    await look(scheduler);
    expect(await lab.rows(job)).toEqual(["10:00 succeeded", "11:00 succeeded"]);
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
      await live(scheduler, 6 * 60, 5);
    };
    await night("2026-03-28T22:59:00Z");
    lab.clock.set("2026-10-24T00:29:00Z");
    await live(scheduler, 5);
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
    expect(took).toBeLessThan(15_000);
  });
});

describe("quiet hours", () => {
  it("leave one row for the night, and hold a result back until the morning", async () => {
    await open("2026-12-23T22:59:00Z");
    const quiet = { start_local: "23:00", end_local: "07:00" };
    const job = await lab.job({ name: "hourly", quiet });
    const late = await lab.job({
      name: "αργά",
      quiet,
      channel: "chat-1",
      trigger: "59 22 * * *",
      does: taskText("work"),
    });
    lab.clock.set("2026-12-24T22:59:00Z");
    const scheduler = lab.scheduler();
    await scheduler.tick();
    lab.clock.advance(6 * MINUTE);
    await scheduler.tick();
    expect(scheduler.running).toEqual([late.job_id]);
    const [execution] = await lab.history(late);
    lab.finish(`run-${execution?.exec_id}`, "succeeded");
    await scheduler.settled();
    await live(scheduler, 7 * 60, 60);
    const rows = await lab.rows(job);
    expect(rows).toEqual(["22:00 succeeded", "23:00 skipped_quiet"]);
    const [message] = lab.outbox();
    expect(message).toMatchObject({ target: "chat-1", due: "2026-12-25T07:00:00.000Z" });
    await live(scheduler, 60, 60);
    expect(await lab.rows(job)).toEqual([...rows, "07:00 succeeded"]);
  });
});

describe("a machine without room", () => {
  it("holds a job, and starts it when there is room again", async () => {
    await open("2026-12-23T09:59:00Z");
    const job = await lab.job({ name: "hourly", policy: "skip" });
    const scheduler = lab.scheduler();
    lab.waits = ["memory"];
    await live(scheduler, 20);
    expect(await lab.rows(job)).toEqual([]);
    expect(lab.notices).toEqual([
      { kind: "held", job: expect.objectContaining({ name: "hourly" }), waitsFor: ["memory"] },
    ]);
    lab.waits = [];
    await look(scheduler);
    expect(await lab.rows(job)).toEqual(["10:00 succeeded"]);
  });

  it("skips the moment after half an hour, and says what it waited for", async () => {
    await open("2026-12-23T09:59:00Z");
    const job = await lab.job({ name: "hourly", channel: "chat-1" });
    const quick = await lab.job({ name: "quick", trigger: "*/10 * * * *" });
    const scheduler = lab.scheduler();
    lab.waits = ["memory", "heat"];
    await live(scheduler, 32);
    const [row] = await lab.history(job);
    expect(row).toMatchObject({
      status: "skipped_pressure",
      scheduled_utc: "2026-12-23T10:00:00.000Z",
      summary: { waits_for: ["memory", "heat"] },
    });
    // The next moment came first here.
    expect(await lab.rows(quick)).toEqual([
      "10:00 skipped_pressure",
      "10:10 skipped_pressure",
      "10:20 skipped_pressure",
    ]);
    expect(lab.outbox().map((message) => message.payload.kind)).toEqual(["cron_skipped"]);
  });

  it("keeps a timer waiting, because nothing would come after it", async () => {
    await open("2026-12-23T09:59:00Z");
    const at_utc = "2026-12-23T10:00:00.000Z";
    const job = await lab.job({
      name: "timer",
      policy: "skip",
      trigger: { kind: "once", at_utc },
      does: remind("Πάρε τηλέφωνο"),
      channel: "chat-1",
    });
    const scheduler = lab.scheduler();
    lab.waits = ["battery"];
    await live(scheduler, 50);
    lab.waits = [];
    await look(scheduler);
    expect(await lab.rows(job)).toEqual(["10:00 succeeded"]);
    expect((await lab.read(job)).next_run_utc).toBeNull();
    expect(lab.outbox().map((message) => message.payload.text)).toEqual(["Πάρε τηλέφωνο"]);
  });
});

describe("several jobs", () => {
  it("run at most so many at once, and the first in line comes first", async () => {
    await open("2026-12-23T09:58:30Z");
    const does = taskText("work");
    const early = await lab.job({ name: "early", trigger: "59 9 * * *", does });
    const jobs = [early];
    for (const name of ["a", "b", "c"]) jobs.push(await lab.job({ name, does, policy: "skip" }));
    const scheduler = lab.scheduler({ atOnce: 2 });
    for (let minutes = 0; minutes < 4; minutes += 1) {
      lab.clock.advance(MINUTE);
      await scheduler.tick();
    }
    await vi.waitFor(() => expect(lab.started).toHaveLength(2), 5000);
    expect(scheduler.running[0]).toBe(early.job_id);
    for (let ended = 0; ended < 4; ended += 1) {
      lab.finish(lab.started[ended]?.contract.run_id ?? "", "succeeded");
      await vi.waitFor(() => expect(scheduler.running.length).toBeLessThan(2), 5000);
      lab.clock.advance(5 * MINUTE);
      await scheduler.tick();
      const begun = Math.min(ended + 3, 4);
      await vi.waitFor(() => expect(lab.started).toHaveLength(begun), 5000);
    }
    // They waited their turn for minutes, and that is not a missed moment.
    for (const job of jobs.slice(1)) expect(await lab.rows(job)).toEqual(["10:00 succeeded"]);
  });

  it("do not suffer from the trouble of one", async () => {
    await open("2026-12-23T09:59:00Z");
    const owner = await lab.owner();
    const broken = await owner.call("cron.register", {
      name: "broken",
      trigger: { kind: "cron_expression", expression: "0 * * * *" },
      timezone: "Nowhere/Land",
      origin_kind: "human",
      blueprint_sha256: "0".repeat(64),
      missed_run_policy: "skip",
      permissions: [],
      next_run_utc: "2026-12-23T10:00:00.000Z",
    });
    const lost = await owner.call("cron.register", {
      name: "χαμένη",
      trigger: { kind: "cron_expression", expression: "0 * * * *" },
      timezone: "UTC",
      origin_kind: "human",
      blueprint_sha256: "0".repeat(64),
      delivery_channel: "chat-1",
      missed_run_policy: "skip",
      permissions: [],
      next_run_utc: "2026-12-23T10:00:00.000Z",
    });
    const good = await lab.job({ name: "good" });
    const scheduler = lab.scheduler({ atOnce: 5 });
    await live(scheduler, 1);
    expect(await lab.rows(good)).toEqual(["10:00 succeeded"]);
    expect(await lab.rows(broken)).toEqual([]);
    expect(lab.notices).toContainEqual({
      kind: "problem",
      job: expect.objectContaining({ name: "broken" }),
      code: "ERR_CRON_TIMEZONE",
    });
    expect(await lab.rows(lost)).toEqual(["10:00 failed"]);
    expect(lab.outbox().map((message) => message.payload.text)).toEqual([
      "Η εργασία «χαμένη» δεν ολοκληρώθηκε: η περιγραφή της δεν διαβάζεται.",
    ]);
  });
});

describe("a job that fails", () => {
  it("five times in a row is paused, and the person reads how to go on", async () => {
    await open("2026-12-23T09:59:00Z");
    const job = await lab.job({ name: "σπασμένη", channel: "chat-1", does: taskText("fail") });
    const scheduler = lab.scheduler();
    await live(scheduler, 1);
    for (let hours = 0; hours < 6; hours += 1) await live(scheduler, 60, 60);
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
    await live(lab.scheduler(), 1);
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
    expect([...lab.runs.values()].map((run) => run.state)).toEqual(["cancelled"]);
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

describe("a job that changes files", () => {
  const project = async (write: (tree: string) => void) => {
    await open("2026-12-23T09:59:00Z");
    const root = makeRepo(lab.home);
    const job = await lab.job({
      name: "τακτοποίηση",
      channel: "chat-1",
      does: taskText("succeed", {
        mode: "worktree",
        project: { project_id: "proj-alpha", root, display_name: "Άλφα" },
      }),
    });
    const worktrees = new Worktrees(join(lab.home, "jobs"));
    const worker: Worker = {
      start: (work) => {
        write(work.worktree ?? "");
        return lab.worker.start(work);
      },
    };
    const scheduler = lab.scheduler({ worktrees, worker });
    await live(scheduler, 1);
    const [row] = await lab.history(job);
    return { root, row, tree: worktrees.pathOf(row?.exec_id ?? "") };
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
    await live(lab.scheduler({ worktrees: new Worktrees(join(lab.home, "jobs")) }), 1);
    const [row] = await lab.history(job);
    expect(row).toMatchObject({ status: "failed", summary: { reason: "worktree" } });
    expect(lab.started).toEqual([]);
  });
});

describe("a scheduler that is killed", () => {
  const start = async (goal: "work" | "succeed") => {
    await open("2026-12-23T09:59:00Z");
    const job = await lab.job({ name: "νυχτερινή", does: taskText(goal), channel: "chat-1" });
    const first = lab.scheduler();
    lab.clock.advance(MINUTE);
    return { job, first };
  };

  it("while its worker works leaves the run to the next one, and the result comes once", async () => {
    const { job, first } = await start("work");
    await first.tick();
    await vi.waitFor(() => expect(lab.started).toHaveLength(1), 5000);
    await lab.kill(first);
    const second = lab.scheduler();
    await vi.waitFor(async () => expect(await second.tick()).toBe("working"), 5000);
    expect(second.running).toEqual([job.job_id]);
    lab.finish(lab.started[0]?.contract.run_id ?? "", "succeeded");
    await second.settled();
    expect(await lab.rows(job)).toEqual(["10:00 succeeded"]);
    expect(lab.started).toHaveLength(1);
    expect(lab.outbox().map((message) => message.payload.kind)).toEqual(["cron_result"]);
    const [row] = await lab.history(job);
    expect(row).toMatchObject({ lease_epoch: 1, tokens_used: 60 });
  });

  it("between the start and the first step has its job started by the next one", async () => {
    const { job, first } = await start("succeed");
    // The moment is begun in the kernel, and the program dies before it does anything more.
    const owner = await lab.owner();
    await first.stop();
    await systemCall(lab.home, "cron.record_execution", {
      job_id: job.job_id,
      scheduled_utc: "2026-12-23T10:00:00.000Z",
      at_utc: "2026-12-23T10:00:00.500Z",
      status: "running",
      next_run_utc: "2026-12-23T11:00:00.000Z",
    });
    expect(await owner.call("cron.history", { job_id: job.job_id })).toHaveLength(1);
    await look(lab.scheduler());
    expect(await lab.rows(job)).toEqual(["10:00 succeeded"]);
    expect(lab.started).toHaveLength(1);
  });

  it("long ago does not start the old work any more", async () => {
    const { job, first } = await start("work");
    await first.tick();
    await vi.waitFor(() => expect(lab.started).toHaveLength(1), 5000);
    await lab.kill(first);
    lab.clock.sleep(31 * MINUTE);
    const second = lab.scheduler();
    await vi.waitFor(async () => expect(await second.tick()).toBe("working"), 5000);
    await second.settled();
    expect(await lab.rows(job)).toEqual(["10:00 failed"]);
    expect(lab.started).toHaveLength(1);
  });

  it("but still writes cannot change what the next one has", async () => {
    const { job, first } = await start("work");
    await first.tick();
    await vi.waitFor(() => expect(lab.started).toHaveLength(1), 5000);
    const [open] = await lab.history(job);
    // Another scheduler took it over while this one could not see it.
    await systemCall(lab.home, "cron.record_execution", {
      job_id: job.job_id,
      scheduled_utc: open?.scheduled_utc,
      at_utc: "2026-12-23T10:05:00.000Z",
      status: "running",
      lease_epoch: 0,
    });
    lab.finish(lab.started[0]?.contract.run_id ?? "", "succeeded");
    await first.settled();
    expect(lab.notices).toContainEqual({
      kind: "problem",
      job: expect.objectContaining({ job_id: job.job_id }),
      code: "ERR_STALE_LEASE",
    });
    expect(await lab.rows(job)).toEqual(["10:00 running"]);
  });
});

describe("a kernel that is gone for a while", () => {
  it("is waited for, and an end that could not be written is written later", async () => {
    await open("2026-12-23T09:59:00Z");
    const job = await lab.job({ name: "hourly", does: taskText("work") });
    const scheduler = lab.scheduler();
    lab.clock.advance(MINUTE);
    await scheduler.tick();
    await vi.waitFor(() => expect(lab.started).toHaveLength(1), 5000);
    await lab.stopKernel();
    lab.finish(lab.started[0]?.contract.run_id ?? "", "succeeded");
    expect(await scheduler.tick()).toBe("offline");
    await lab.startKernel();
    await scheduler.settled();
    expect(await lab.rows(job)).toEqual(["10:00 succeeded"]);
    lab.clock.advance(HOUR);
    expect(await scheduler.tick()).toBe("working");
    expect(scheduler.running).toEqual([job.job_id]);
  }, 60_000);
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
    const asked = await owner.call("cron.trigger_now", { job_id: job.job_id });
    lab.clock.set(asked.next_run_utc ?? "");
    await look(scheduler);
    expect(await lab.history(job)).toMatchObject([
      { status: "succeeded", scheduled_utc: asked.next_run_utc },
    ]);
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
    const due = await owner.call("cron.trigger_now", { job_id: job.job_id });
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
    await vi.waitFor(async () => expect(await scheduler.tick()).toBe("working"), 5000);
    lab.clock.advance(MINUTE);
    scheduler.wake();
    await vi.waitFor(async () => expect(await lab.rows(job)).toEqual(["10:00 succeeded"]), 5000);
    await scheduler.stop();
    lab.clock.advance(HOUR);
    scheduler.wake();
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(await lab.rows(job)).toHaveLength(1);
  });
});
