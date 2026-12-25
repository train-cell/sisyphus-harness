/**
 * A job whose stored row cannot be read (guide, "When a job cannot be read"): it stops alone, it is named everywhere, and a person can
 * pause it.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CronService } from "../src/service.ts";
import { Lab, remind, taskText } from "./support/lab.ts";
import { HOUR, live, look, MINUTE } from "./support/steps.ts";

let lab: Lab;
let service: CronService;
beforeEach(async () => {
  lab = await Lab.open("2026-12-23T09:30:00Z");
  service = await lab.service();
});
afterEach(() => lab.close());

const told = () =>
  lab
    .outbox()
    .flatMap(({ payload, target }) =>
      payload.kind === "cron_unreadable" ? [{ target, text: payload.text }] : [],
    );
const named = () => lab.notices.filter(({ kind }) => kind === "unreadable");
const YEARLY = `trigger_json = '{"kind":"yearly"}'`;

describe("a job that cannot be read", () => {
  it.each([
    ["an unknown trigger", YEARLY, "trigger/kind"],
    ["broken JSON", "trigger_json = '{'", "trigger"],
    // The kernel reads these two, and this program knows that no clock ever shows them.
    ["a zone that is nowhere", "timezone = 'Nowhere/Land'", "timezone"],
    [
      "a minute that never comes",
      `trigger_json = '{"kind":"cron_expression","expression":"61 * * * *"}'`,
      "trigger/expression",
    ],
  ])("because of %s stops alone, and the person reads its name once", async (_, change, member) => {
    const broken = await lab.job({ name: "σπασμένη", channel: "chat-1", does: remind("α") });
    const good = await lab.job({ name: "καλή", channel: "chat-1", does: remind("β") });
    lab.damage(broken, change);
    const scheduler = lab.scheduler();
    await live(lab, scheduler, 120, 30);
    expect(await lab.rows(good)).toEqual(["10:00 succeeded", "11:00 succeeded"]);
    expect(await lab.rows(broken)).toEqual([]);
    expect(named()).toMatchObject([
      { job: { job_id: broken.job_id, name: "σπασμένη", problem: expect.stringMatching(member) } },
    ]);
    expect(lab.notices.filter(({ kind }) => kind === "problem")).toEqual([]);
    const text = `Αυτές οι εργασίες δεν τρέχουν, γιατί τα στοιχεία τους δεν διαβάζονται:\n- «σπασμένη» (${member})\nΟι άλλες εργασίες συνεχίζουν. Βάλε αυτές σε παύση και φτιάξε νέες με άλλο όνομα.`;
    expect(told()).toEqual([{ target: "chat-1", text }]);
  });

  it("is told again by the scheduler of another day, until it is paused", async () => {
    const broken = await lab.job({ name: "broken", channel: "chat-1" });
    const quiet = await lab.job({ name: "no channel" });
    for (const job of [broken, quiet]) lab.damage(job, YEARLY);
    const start = async (): Promise<void> => {
      const scheduler = lab.scheduler();
      await look(scheduler);
      await scheduler.stop();
    };
    await start();
    await start();
    const text = `These jobs do not run, because their stored records cannot be read:\n- "broken" (trigger/kind)\nThe other jobs go on. Pause these and make new ones with other names.`;
    expect(told()).toEqual([{ target: "chat-1", text }]);
    lab.clock.sleep(24 * HOUR);
    await start();
    expect(told()).toHaveLength(2);
    expect(await service.pause(broken.job_id)).toBeNull();
    lab.clock.sleep(24 * HOUR);
    await start();
    expect(told()).toHaveLength(2);
  });

  it("is told although another one was told on the same day, before the scheduler began anew", async () => {
    const jobs = [];
    for (const name of ["first", "second"]) jobs.push(await lab.job({ name, channel: "chat-1" }));
    for (const job of jobs) {
      lab.damage(job, YEARLY);
      // Twice, because a message that is the same goes out once.
      for (let starts = 0; starts < 2; starts += 1) {
        const scheduler = lab.scheduler();
        await look(scheduler);
        await scheduler.stop();
      }
    }
    const names = told().map(({ text }) =>
      [...String(text).matchAll(/"(\w+)"/g)].map(([, name]) => name),
    );
    expect(names).toEqual([["first"], ["first", "second"]]);
  });

  it("because its ID is damaged stops alone too", async () => {
    const broken = await lab.job({ name: "σπασμένη", channel: "chat-1", does: remind("α") });
    const good = await lab.job({ name: "καλή", does: remind("β") });
    lab.damage(broken, "job_id = CAST(x'6a6f62ff' AS TEXT)");
    await live(lab, lab.scheduler(), 60, 30);
    expect(await lab.rows(good)).toEqual(["10:00 succeeded"]);
    expect(named()).toMatchObject([
      { job: { name: "σπασμένη", problem: expect.stringMatching(/^\/job_id: /) } },
    ]);
    expect(told()).toHaveLength(1);
    expect((await service.list()).map(({ name, job }) => [name, job === null])).toEqual([
      ["καλή", false],
      ["σπασμένη", true],
    ]);
  });

  it("is in the list of the person, who can pause it and nothing else", async () => {
    const broken = await lab.job({ name: "σπασμένη" });
    const lost = await lab.job({ name: "χαμένη" });
    const good = await lab.job({ name: "καλή" });
    await live(lab, lab.scheduler({ atOnce: 3 }), 30, 30);
    lab.damage(broken, YEARLY);
    lab.damage(lost, "timezone = 'Nowhere/Land'");
    expect(await service.list()).toMatchObject([
      { job_id: good.job_id, name: "καλή", state: "ενεργή", problem: null },
      {
        job_id: broken.job_id,
        name: "σπασμένη",
        job: null,
        schedule: null,
        next: null,
        state: "δεν διαβάζεται",
        problem: expect.stringMatching(/^\/trigger\/kind: /),
      },
      {
        name: "χαμένη",
        job: null,
        state: "δεν διαβάζεται",
        problem: expect.stringMatching(/Nowhere/),
      },
    ]);
    for (const { job_id } of [broken, lost]) {
      const refused = { code: "ERR_CRON_UNREADABLE", path: "/job_id" };
      await expect(service.runNow(job_id)).rejects.toMatchObject(refused);
      await expect(service.resume(job_id)).rejects.toMatchObject(refused);
      expect(await service.history(job_id)).toMatchObject([
        { at: "2026-12-23 10:00", status: "ολοκληρώθηκε" },
      ]);
      await service.pause(job_id);
    }
    expect((await service.list()).map(({ state }) => state)).toEqual([
      "ενεργή",
      "σε παύση, δεν διαβάζεται",
      "σε παύση, δεν διαβάζεται",
    ]);
  });

  it("runs again when it is repaired, and a second damage is told again", async () => {
    const job = await lab.job({ name: "hourly", policy: "skip" });
    const scheduler = lab.scheduler();
    lab.damage(job, YEARLY);
    await live(lab, scheduler, 60, 30);
    const repaired = `trigger_json = '{"kind":"cron_expression","expression":"0 * * * *"}'`;
    lab.damage(job, repaired);
    await live(lab, scheduler, 60, 30);
    expect(await lab.rows(job)).toEqual(["10:00 skipped_missed", "11:00 succeeded"]);
    expect(named()).toHaveLength(1);
    lab.damage(job, YEARLY);
    await look(scheduler);
    expect(named()).toHaveLength(2);
  });

  it("keeps the run that goes on, and the next scheduler follows it after the repair", async () => {
    const does = taskText("work", { deadline_minutes: 600 });
    const ends = await lab.job({ name: "ends", does });
    const waits = await lab.job({ name: "waits", does });
    const first = lab.scheduler();
    lab.clock.advance(30 * MINUTE);
    await first.tick();
    await vi.waitFor(() => expect(lab.started).toHaveLength(2), 60_000);
    for (const job of [ends, waits]) lab.damage(job, "timezone = '+03:00'");
    await lab.finish(lab.started[0]?.contract.run_id ?? "", "succeeded");
    await vi.waitFor(() => expect(first.running).toEqual([waits.job_id]), 60_000);
    expect(await lab.rows(ends)).toEqual(["10:00 succeeded"]);
    await lab.kill(first);
    const second = lab.scheduler();
    await second.tick();
    expect(second.running).toEqual([]);
    lab.damage(waits, "timezone = 'UTC'");
    await second.tick();
    expect(second.running).toEqual([waits.job_id]);
    await lab.finish(lab.started[1]?.contract.run_id ?? "", "succeeded");
    await second.settled();
    expect(await lab.rows(waits)).toEqual(["10:00 succeeded"]);
  });
});
