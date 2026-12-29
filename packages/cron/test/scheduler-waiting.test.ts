import { afterEach, describe, expect, it, vi } from "vitest";
import { Lab, remind, taskText } from "./support/lab.ts";
import { live, look, MINUTE } from "./support/steps.ts";

let lab: Lab;
afterEach(() => lab.close());

const open = async (start: string): Promise<void> => {
  lab = await Lab.open(start);
};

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
    await vi.waitFor(() => expect(scheduler.running).toEqual([late.job_id]), 60_000);
    lab.clock.advance(6 * MINUTE);
    await scheduler.tick();
    expect(scheduler.running).toEqual([late.job_id]);
    const [execution] = await lab.history(late);
    await lab.finish(`run-${execution?.exec_id}`, "succeeded");
    await scheduler.settled();
    await live(lab, scheduler, 7 * 60, 60);
    const rows = await lab.rows(job);
    expect(rows).toEqual(["22:00 succeeded", "23:00 skipped_quiet"]);
    const [message] = lab.outbox();
    expect(message).toMatchObject({ target: "chat-1", due: "2026-12-25T07:00:00.000Z" });
    await live(lab, scheduler, 60, 60);
    expect(await lab.rows(job)).toEqual([...rows, "07:00 succeeded"]);
  });
});

describe("a machine without room", () => {
  it("holds a job, and starts it when there is room again", async () => {
    await open("2026-12-23T09:59:00Z");
    const job = await lab.job({ name: "hourly", policy: "skip" });
    const scheduler = lab.scheduler();
    lab.waits = ["memory"];
    await live(lab, scheduler, 20);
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
    await live(lab, scheduler, 32);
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

  it("lets a reminder go out on time: it starts no program, so neither a busy machine nor other jobs hold it back", async () => {
    await open("2026-12-23T09:58:30Z");
    const long = { trigger: "59 9 * * *", does: taskText("work") };
    for (const name of ["a", "b"]) await lab.job({ name, ...long });
    const pills = await lab.job({
      name: "pills",
      does: remind("Πάρε τα χάπια"),
      channel: "chat-1",
    });
    const work = await lab.job({ name: "work" });
    const scheduler = lab.scheduler({ atOnce: 2 });
    lab.clock.advance(MINUTE);
    await scheduler.tick();
    // Both work on, so there is no place for another job.
    expect(scheduler.running).toHaveLength(2);
    // What the kernel says at a load of two programs for each core, while a run of the person works.
    lab.waits = ["foreground", "load", "memory", "battery", "heat"];
    lab.clock.advance(MINUTE);
    await scheduler.tick();
    const said = async () => await lab.rows(pills);
    await expect.poll(said, { timeout: 60_000 }).toEqual(["10:00 succeeded"]);
    expect(lab.outbox().map((message) => message.payload.text)).toEqual(["Πάρε τα χάπια"]);
    expect(await lab.rows(work)).toEqual([]);
  });

  it("holds a reminder while the person is away and has allowed no jobs", async () => {
    await open("2026-12-23T09:59:00Z");
    const job = await lab.job({ name: "pills", does: remind("Πάρε τα χάπια"), policy: "skip" });
    const scheduler = lab.scheduler();
    lab.waits = ["load", "away"];
    await live(lab, scheduler, 5);
    expect(await lab.rows(job)).toEqual([]);
    expect(lab.notices).toMatchObject([{ kind: "held", waitsFor: ["away"] }]);
    lab.waits = ["load"];
    await look(scheduler);
    expect(await lab.rows(job)).toEqual(["10:00 succeeded"]);
  });

  it("keeps a timer waiting, because nothing would come after it", async () => {
    await open("2026-12-23T09:59:00Z");
    const at_utc = "2026-12-23T10:00:00.000Z";
    const job = await lab.job({
      name: "timer",
      policy: "skip",
      trigger: { kind: "once", at_utc },
      channel: "chat-1",
    });
    const scheduler = lab.scheduler();
    lab.waits = ["battery"];
    await live(lab, scheduler, 50);
    lab.waits = [];
    await look(scheduler);
    expect(await lab.rows(job)).toEqual(["10:00 succeeded"]);
    expect((await lab.read(job)).next_run_utc).toBeNull();
    expect(lab.outbox().map((message) => message.payload.kind)).toEqual(["cron_result"]);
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
    await vi.waitFor(() => expect(lab.started).toHaveLength(2), 60_000);
    expect(scheduler.running[0]).toBe(early.job_id);
    for (let ended = 0; ended < 4; ended += 1) {
      await lab.finish(lab.started[ended]?.contract.run_id ?? "", "succeeded");
      // One goes on beside it, and nobody beside the last one.
      await vi.waitFor(() => expect(scheduler.running).toHaveLength(ended < 3 ? 1 : 0), 60_000);
      lab.clock.advance(5 * MINUTE);
      await scheduler.tick();
      const begun = Math.min(ended + 3, 4);
      await vi.waitFor(() => expect(lab.started).toHaveLength(begun), 60_000);
    }
    // They waited their turn for minutes, and that is not a missed moment.
    for (const job of jobs.slice(1)) expect(await lab.rows(job)).toEqual(["10:00 succeeded"]);
  });

  it("begin in the order in which they came, whatever their names are", async () => {
    await open("2026-12-23T09:58:30Z");
    const does = taskText("work");
    const names = new Map<string, string>();
    for (const [name, minute] of [
      ["busy", 59],
      ["ω", 1],
      ["b", 2],
      ["a", 3],
    ] as const) {
      const hour = name === "busy" ? 9 : 10;
      const job = await lab.job({ name, trigger: `${minute} ${hour} * * *`, does });
      names.set(job.job_id, name);
    }
    const scheduler = lab.scheduler({ atOnce: 1 });
    for (let minutes = 0; minutes < 6; minutes += 1) {
      lab.clock.advance(MINUTE);
      await scheduler.tick();
    }
    const order: (string | undefined)[] = [];
    for (let ended = 0; ended < 4; ended += 1) {
      await vi.waitFor(() => expect(lab.started).toHaveLength(ended + 1), 60_000);
      order.push(names.get(scheduler.running[0] ?? ""));
      await lab.finish(lab.started[ended]?.contract.run_id ?? "", "succeeded");
      await scheduler.settled();
      await scheduler.tick();
    }
    expect(order).toEqual(["busy", "ω", "b", "a"]);
  });

  it("that waited for their turn still get the whole time to wait for room", async () => {
    await open("2026-12-23T09:58:30Z");
    const does = taskText("work", { deadline_minutes: 120 });
    await lab.job({ name: "busy", trigger: "59 9 * * *", does });
    const job = await lab.job({ name: "patient", trigger: "0 10 * * *" });
    const scheduler = lab.scheduler({ atOnce: 1 });
    const pass = async (minutes: number): Promise<void> => {
      for (let passed = 0; passed < minutes; passed += 1) {
        lab.clock.advance(MINUTE);
        await scheduler.tick();
      }
    };
    await pass(40);
    await vi.waitFor(() => expect(lab.started).toHaveLength(1), 60_000);
    // The other job ends, and in the same moment the machine has no room.
    lab.waits = ["heat"];
    await pass(2);
    await lab.finish(lab.started[0]?.contract.run_id ?? "", "succeeded");
    await scheduler.settled();
    await pass(29);
    expect(await lab.rows(job)).toEqual([]);
    await pass(3);
    expect(await lab.history(job)).toMatchObject([
      { status: "skipped_pressure", summary: { waits_for: ["heat"] } },
    ]);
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
    await live(lab, scheduler, 1);
    expect(await lab.rows(good)).toEqual(["10:00 succeeded"]);
    expect(await lab.rows(broken)).toEqual([]);
    expect(lab.notices).toContainEqual({
      kind: "unreadable",
      job: expect.objectContaining({
        name: "broken",
        problem: expect.stringMatching(/^\/timezone: "Nowhere\/Land" is not a time zone/),
      }),
    });
    expect(await lab.rows(lost)).toEqual(["10:00 failed"]);
    expect(lab.outbox().map((message) => message.payload.text)).toEqual([
      "Η εργασία «χαμένη» δεν ολοκληρώθηκε: η περιγραφή της δεν διαβάζεται.",
    ]);
  });
});
