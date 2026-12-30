import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { OFFER_FILE } from "../src/offers.ts";
import { rightsOf } from "../src/rights.ts";
import type { JobWish } from "../src/service.ts";
import { CronService } from "../src/service.ts";
import { Lab, remind, taskText } from "./support/lab.ts";

let lab: Lab;
let service: CronService;
let changes = 0;

beforeEach(async () => {
  // Wednesday, 10:00 in Athens.
  lab = await Lab.open("2026-12-23T08:00:00Z");
  changes = 0;
  const owner = await lab.owner();
  service = new CronService({
    call: owner.call.bind(owner),
    clock: lab.clock,
    onChange: () => {
      changes += 1;
    },
  });
});
afterEach(() => lab.close());

const wish = (more: Partial<JobWish> = {}): JobWish => ({
  name: "χάπια",
  text: "κάθε Δευτέρα στις 9",
  timezone: "Europe/Athens",
  does: remind("Πάρε τα χάπια"),
  ...more,
});
const refusal = async (act: () => unknown): Promise<string> => {
  try {
    await act();
  } catch (error) {
    return (error as { code: string }).code;
  }
  return "taken";
};

describe("an offer of a live blueprint", () => {
  it("says what it would do and with which rights, and that schedule, zone and next moment are to choose", async () => {
    const folder = join(lab.home, "offers");
    const task = taskText("succeed", { tool_classes: ["read", "session"] });
    for (const [name, does] of [
      ["review", task],
      ["pills", remind("Πάρε τα χάπια")],
    ] as const) {
      mkdirSync(join(folder, name), { recursive: true });
      writeFileSync(join(folder, name, OFFER_FILE), JSON.stringify(does));
    }
    const owner = await lab.owner();
    const call = owner.call.bind(owner);
    const offering = new CronService({ call, clock: lab.clock, offersFolders: [folder] });
    const [pills, review] = await offering.list();
    expect(pills).toMatchObject({ job_id: "offer:pills", schedule: null, next: null, job: null });
    expect(pills?.notes).toEqual([
      "Θυμίζει: Πάρε τα χάπια",
      "Δικαιώματα: κανένα",
      expect.stringContaining("Δεν έχει δικό της πρόγραμμα, ζώνη ώρας ή επόμενη φορά"),
    ]);
    expect(review?.notes).toEqual([
      "Does: succeed",
      "Rights: reads the whole project · reads past conversations · sees how tasks go",
      expect.stringContaining("no schedule, no zone and no next moment of its own"),
    ]);
  });
});

describe("an offer of a command", () => {
  it("is none: a part of the store can come from a model, so its command would stand under a yes to a schedule", async () => {
    const folder = join(lab.home, "offered-commands");
    mkdirSync(join(folder, "nightly"), { recursive: true });
    const does = {
      ...{ format: "cron_blueprint/1", kind: "person_command", command: "git status" },
      project: { project_id: "proj-alpha", root: "/work/alpha", display_name: "Άλφα" },
      ...{ mode: "plan", editable_scope: [], deadline_minutes: 5 },
    };
    writeFileSync(join(folder, "nightly", OFFER_FILE), JSON.stringify(does));
    const owner = await lab.owner();
    const call = owner.call.bind(owner);
    const offering = new CronService({ call, clock: lab.clock, offersFolders: [folder] });
    const [offer] = (await offering.list()).filter(({ job_id }) => job_id === "offer:nightly");
    expect(offer).toMatchObject({ notes: [], problem: expect.stringContaining("/kind") });
  });
});

describe("an offer that the harness has made of a habit", () => {
  const HABIT = {
    ...{ format: "cron_offer/1", kind: "task", goal: "Πες μου τι άλλαξε χθες" },
    ...{ project_id: "proj-alpha", mode: "plan", editable_scope: [], tool_classes: ["read"] },
    privacy: { local_only: true, allowed_providers: ["local"] },
    ...{ caps: { max_tokens: 9_000 }, deadline_minutes: 120 },
    when: { expression: "0 9 * * 1-5", timezone: "Europe/Athens" },
  };
  const offering = async (name: string, does: object, own: readonly string[] | null = [name]) => {
    const folder = join(lab.home, "offered-habits", name);
    mkdirSync(join(folder, name), { recursive: true });
    writeFileSync(join(folder, name, OFFER_FILE), JSON.stringify(does));
    const owner = await lab.owner();
    const call = owner.call.bind(owner);
    const options = { call, clock: lab.clock, offersFolders: [folder] };
    if (own === null) return new CronService(options);
    return new CronService({ ...options, isOwnPart: async (id) => own.includes(id) });
  };

  it("is listed with its own time and the command that takes it, and still has no next moment", async () => {
    const calendar = await offering("morning", HABIT);
    const [line] = (await calendar.list()).filter(({ job_id }) => job_id === "offer:morning");
    expect(line).toMatchObject({
      ...{ job: null, next: null, problem: null },
      schedule: "Δευτέρα έως Παρασκευή στις 09:00",
      notes: [
        "Κάνει: Πες μου τι άλλαξε χθες",
        "Δικαιώματα: διαβάζει όλο το έργο",
        expect.stringContaining("cron task --offer morning"),
      ],
    });
    expect((await calendar.offeredTasks()).get("morning")).toEqual(HABIT);
  });

  it.each([
    ["a folder of this computer", { project: { root: "/work/alpha" } }, "project"],
    ["a model", { model_profile: "profile-small" }, "model_profile"],
    ["a right to make other jobs", { tool_classes: ["read", "cron"] }, "/tool_classes"],
    ["places in a job that only reads", { editable_scope: ["src"] }, "/editable_scope"],
    ["a zone that is none", { when: { ...HABIT.when, timezone: "Mars/Base" } }, "Mars/Base"],
    ["a time that is none", { when: { ...HABIT.when, expression: "0 25 * * *" } }, "25"],
    ["no time", { when: undefined }, "/when"],
  ])("with %s is none, and says why", async (what, change, why) => {
    const name = what.replaceAll(" ", "-");
    const calendar = await offering(name, { ...HABIT, ...change });
    const [line] = (await calendar.list()).filter(({ job_id }) => job_id === `offer:${name}`);
    expect(line).toMatchObject({ schedule: null, notes: [] });
    expect(line?.problem).toContain(why);
    expect((await calendar.offeredTasks()).size).toBe(0);
  });

  it.each([
    ["in a part that somebody else has made", []],
    ["when nobody can say who has made its part", null],
  ])("%s is none, and no word of it is told", async (what, own) => {
    const name = what.replaceAll(" ", "-");
    const calendar = await offering(name, HABIT, own);
    const [line] = (await calendar.list()).filter(({ job_id }) => job_id === `offer:${name}`);
    expect(line).toMatchObject({ schedule: null, notes: [] });
    expect(line?.problem).toContain("only this harness says");
    expect(JSON.stringify(line)).not.toContain(HABIT.goal);
    expect((await calendar.offeredTasks()).size).toBe(0);
  });
});

describe("a proposal", () => {
  it("shows the next three moments, and saves nothing", async () => {
    const proposal = service.propose(wish());
    expect(proposal).toMatchObject({
      schedule: "κάθε Δευτέρα στις 09:00",
      next: ["2026-12-28 09:00", "2027-01-04 09:00", "2027-01-11 09:00"],
      next_utc: [
        "2026-12-28T07:00:00.000Z",
        "2027-01-04T07:00:00.000Z",
        "2027-01-11T07:00:00.000Z",
      ],
      notes: [],
    });
    expect(await service.list()).toEqual([]);
    expect(changes).toBe(0);
  });

  it("has the rights that its work needs, or those that a person has named, and the kernel holds it to them", async () => {
    const task = taskText("succeed");
    const needed = service.propose(wish({ does: task }));
    expect(needed.job.permissions).toEqual(rightsOf(task));
    expect(needed.job.permissions).not.toEqual([]);
    const permissions: JobWish["permissions"] = [{ permission: "fs_read", scopes: ["docs"] }];
    const named = service.propose(wish({ does: task, permissions }));
    expect(named.notes).toEqual([]);
    expect(await service.save(named)).toMatchObject({ permissions, permissions_applied: true });
    await service.save(service.propose(wish({ name: "pills", text: "every day at 9" })));
    expect(await service.list()).toMatchObject([
      { name: "pills", job: { permissions: [] }, notes: [] },
      { name: "χάπια", job: { permissions }, notes: [] },
    ]);
  });

  it("in English answers in English, and says what it guessed", () => {
    const proposal = service.propose(wish({ name: "pills", text: "every evening" }));
    expect(proposal.schedule).toBe("every day at 20:00");
    expect(proposal.notes).toEqual(["You named no time, so I took 20:00."]);
  });

  it("takes a schedule in five fields, with names, in its stored form", () => {
    const trigger = { kind: "cron_expression", expression: "0  9 * * MON-FRI" } as const;
    const { text: _, ...rest } = wish();
    const proposal = service.propose({ ...rest, trigger });
    expect(proposal.job.trigger).toEqual({ kind: "cron_expression", expression: "0 9 * * 1-5" });
    expect(proposal.schedule).toBe("Δευτέρα έως Παρασκευή στις 09:00");
  });

  it("shows only moments that will run, and refuses a job that never would", async () => {
    const quiet_hours = { start_local: "22:00", end_local: "08:00" };
    const hourly = service.propose(wish({ text: "κάθε 6 ώρες", quiet_hours }));
    expect(hourly.next).toEqual(["2026-12-23 12:00", "2026-12-23 18:00", "2026-12-24 12:00"]);
    expect(hourly.notes).toEqual(["Στις ώρες ησυχίας, 22:00 έως 08:00, δεν τρέχει."]);
    const night = () => service.propose(wish({ text: "κάθε μέρα στις 3 το πρωί", quiet_hours }));
    expect(await refusal(night)).toBe("ERR_CRON_QUIET_HOURS");
    const timer = service.propose(wish({ text: "απόψε στις 11", quiet_hours }));
    expect(timer.next).toEqual(["2026-12-24 08:00"]);
    expect(timer.notes).toEqual(["Πέφτει σε ώρες ησυχίας, οπότε περιμένει ως τις 08:00."]);
  });

  it.each([
    ["a zone that is none", { timezone: "Athens" }, "ERR_CRON_TIMEZONE"],
    ["no schedule in the words", { text: "κάποτε" }, "ERR_CRON_PHRASE"],
    ["no name", { name: "  " }, "ERR_CRON_NAME"],
    ["a name of two lines", { name: "a\nb" }, "ERR_CRON_NAME"],
    ["a long name", { name: "α".repeat(65) }, "ERR_CRON_NAME"],
    [
      "a task that may start jobs",
      { does: { ...taskText("succeed"), tool_classes: ["cron"] } },
      "ERR_CRON_BLUEPRINT",
    ],
    [
      "quiet hours of no length",
      { quiet_hours: { start_local: "09:00", end_local: "09:00" } },
      "ERR_CRON_QUIET_HOURS",
    ],
  ])("refuses %s", async (_, more, code) => {
    expect(await refusal(() => service.propose(wish(more as Partial<JobWish>)))).toBe(code);
  });

  it("refuses a timer in the past and a wish with two schedules or none", async () => {
    const { text: _, ...rest } = wish();
    const past = { kind: "once", at_utc: "2026-12-23T07:59:00.000Z" } as const;
    expect(await refusal(() => service.propose({ ...rest, trigger: past }))).toBe("ERR_CRON_NEVER");
    expect(await refusal(() => service.propose({ ...wish(), trigger: past }))).toBe(
      "ERR_CRON_PHRASE",
    );
    expect(await refusal(() => service.propose(rest))).toBe("ERR_CRON_PHRASE");
  });
});

describe("a saved job", () => {
  it("is in the kernel as it was shown, and runs at its moment", async () => {
    const job = await service.save(service.propose(wish({ delivery_channel: "chat-1" })));
    expect(job).toMatchObject({
      name: "χάπια",
      origin_kind: "human",
      missed_run_policy: "run_once",
      next_run_utc: "2026-12-28T07:00:00.000Z",
    });
    expect(changes).toBe(1);
    const scheduler = lab.scheduler();
    lab.clock.set("2026-12-28T07:00:00Z");
    await scheduler.tick();
    await scheduler.settled();
    expect(lab.outbox().map((message) => message.payload.text)).toEqual(["Πάρε τα χάπια"]);
    const [entry] = await service.list();
    expect(entry).toMatchObject({
      schedule: "κάθε Δευτέρα στις 09:00",
      next: "2027-01-04 09:00",
      state: "ενεργή",
    });
    expect(await service.history(job.job_id)).toMatchObject([
      { at: "2026-12-28 09:00", status: "ολοκληρώθηκε", text: "Πάρε τα χάπια" },
    ]);
  });

  it("that a person saw too long ago has to be looked at again", async () => {
    const proposal = service.propose(wish({ text: "σε 20 λεπτά" }));
    const daily = service.propose(wish({ text: "κάθε μέρα στις 11" }));
    lab.clock.advance(3 * 3_600_000);
    expect(await refusal(() => service.save(proposal))).toBe("ERR_CRON_PROPOSAL_OLD");
    expect(await refusal(() => service.save(daily))).toBe("ERR_CRON_PROPOSAL_OLD");
    expect(await service.list()).toEqual([]);
  });

  it("cannot be changed between the look and the yes", async () => {
    const proposal = service.propose(wish());
    const trigger = { kind: "cron_expression", expression: "* * * * *" } as const;
    const other = { ...proposal, job: { ...proposal.job, trigger } };
    expect(await refusal(() => service.save(other))).toBe("ERR_CRON_PROPOSAL_OLD");
    // It went through a screen in another process, and nothing of it changed.
    await service.save(JSON.parse(JSON.stringify(proposal)));
    expect(await service.list()).toHaveLength(1);
  });

  it("has a name of its own", async () => {
    await service.save(service.propose(wish()));
    const second = () => service.save(service.propose(wish({ text: "κάθε Τρίτη στις 9" })));
    expect(await refusal(second)).toBe("ERR_COMMAND_CONFLICT");
  });

  it("can be paused and resumed, and then plans from now on", async () => {
    const job = await service.save(service.propose(wish({ text: "κάθε μέρα στις 11" })));
    await service.pause(job.job_id);
    lab.clock.set("2026-12-26T12:00:00Z");
    const scheduler = lab.scheduler();
    await scheduler.tick();
    const [paused] = await service.list();
    expect(paused).toMatchObject({ state: "σε παύση", next: null });
    // The time is that of the kernel, on the clock of the job.
    expect(paused?.notes).toEqual([
      expect.stringMatching(/^Την έβαλες εσύ σε παύση, \d{4}-\d\d-\d\d \d\d:\d\d\.$/),
    ]);
    const resumed = await service.resume(job.job_id);
    expect(resumed.next_run_utc).toBe("2026-12-27T09:00:00.000Z");
    expect((await service.list())[0]?.notes).toEqual([]);
    await scheduler.tick();
    expect(await service.history(job.job_id)).toEqual([]);
    expect(changes).toBe(3);
  });

  it("that was a timer and is over cannot be resumed", async () => {
    const job = await service.save(service.propose(wish({ text: "σε 20 λεπτά" })));
    await service.pause(job.job_id);
    lab.clock.advance(3_600_000);
    expect(await refusal(() => service.resume(job.job_id))).toBe("ERR_CRON_NEVER");
    // So nobody is told to resume it.
    const [line] = await service.list();
    expect(line).toMatchObject({ state: "σε παύση", is_over: true });
    expect(line?.notes).toEqual([
      expect.stringContaining("σε παύση"),
      "Η μία της στιγμή πέρασε. Τίποτα δεν την ξεκινά πια από μόνο του.",
    ]);
    expect(await refusal(() => service.resume("job-none"))).toBe("ERR_NOT_FOUND");
  });
});

describe("an event", () => {
  it("starts every job that waits for it, and no other", async () => {
    const { text: _, ...rest } = wish();
    const trigger = { kind: "event", event: "project_opened" } as const;
    const first = await service.save(service.propose({ ...rest, trigger }));
    await service.save(
      service.propose({ ...rest, name: "άλλη", trigger: { kind: "event", event: "other" } }),
    );
    const asleep = await service.save(service.propose({ ...rest, name: "κλειστή", trigger }));
    await service.pause(asleep.job_id);
    expect(service.propose({ ...rest, name: "τρίτη", trigger })).toMatchObject({
      schedule: "όταν συμβεί «project_opened»",
      next: [],
    });
    expect(await service.emit("project_opened")).toEqual([first.job_id]);
    expect(await service.emit("nobody_waits")).toEqual([]);
    // The same happening told twice is one, and the next one is another. A paused job stays asleep for both.
    expect(await service.emit("project_opened", "row-1")).toEqual([first.job_id]);
    const times = async () =>
      (await service.list()).flatMap(({ job }) => (job?.next_run_utc ? [job.job_id] : []));
    expect(await times()).toEqual([first.job_id]);
    expect(await refusal(() => service.emit("Not a name"))).toBe("ERR_CRON_EVENT");
  });
});

describe("a job", () => {
  it("cannot make, change or start jobs", async () => {
    const owner = await lab.owner();
    const job = await service.save(service.propose(wish()));
    const inside = new CronService({
      call: owner.call.bind(owner),
      clock: lab.clock,
      origin: "cron_run",
    });
    const proposal = inside.propose(wish({ name: "δεύτερη" }));
    const acts = [
      () => inside.save(proposal),
      () => inside.pause(job.job_id),
      () => inside.resume(job.job_id),
      () => inside.runNow(job.job_id),
      () => inside.emit("project_opened"),
    ];
    for (const act of acts) expect(await refusal(act)).toBe("ERR_CRON_FROM_JOB");
    expect(await inside.list()).toHaveLength(1);
  });
});
