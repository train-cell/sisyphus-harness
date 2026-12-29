/**
 * The jobs of the settings page (plan §13, H9): the next three moments of a job on the clock of its zone, also over the change to summer
 * time; the last run and the moments that were missed; the rights of a job, to which the kernel holds its runs; a proposal that is
 * refused with its sentence; and a yes that saves only the moments that were shown. The kernel is a fake here: it answers the four methods
 * that the page reads and writes, and each answer has the shape of the contract.
 */

import { type Call, SimClock } from "@harness/cron";
import { KernelError } from "@harness/protocol";
import { describe, expect, it } from "vitest";
import { jobsViewOf, proposeJobOf, resumeJobOf, saveJobOf } from "../../src/work/jobs.ts";

type Row = Record<string, unknown>;

/**
 * Keeps the jobs and the executions it is given, and answers as the contract says.
 * stands in: the kernel, for jobs of March 2027 with an old history and with zones that it would never take. The same functions work with the
 * real kernel in `apps/web/e2e/settings-jobs.spec.ts`: a job is made, asked to run, paused and resumed there.
 */
/** The executions whose run is not there: a reminder never has one. */
const NO_RUN = new Set(["run-r1"]);

function kernelOf(
  jobs: Row[],
  executions: Record<string, Row[]> = {},
): { call: Call; calls: string[] } {
  const calls: string[] = [];
  const registered: Row[] = [];
  const handler = async (method: string, params: unknown): Promise<unknown> => {
    calls.push(method);
    const input = (params ?? {}) as Row;
    if (method === "cron.list")
      return { items: [...jobs, ...registered], unreadable: [], next_cursor: null };
    if (method === "cron.history") {
      const rows = (executions[String(input.job_id)] ?? []).filter(
        (row) => input.status === undefined || row.status === input.status,
      );
      return rows.slice(0, Number(input.limit ?? rows.length));
    }
    if (method === "run.get") {
      if (NO_RUN.has(String(input.run_id)))
        throw new KernelError({
          code: "ERR_NOT_FOUND",
          message: "no such run",
          outcome: "answered",
        });
      return {};
    }
    if (method === "store.put_blob") return { sha256: "ab".repeat(32) };
    if (method === "cron.register") {
      const job = {
        ...input,
        job_id: `job-${registered.length + 1}`,
        enabled: true,
        last_run_utc: null,
        asked_utc: null,
        consecutive_failures: 0,
        permissions_applied: true,
      };
      registered.push(job);
      return job;
    }
    throw new Error(`the fake kernel has no method ${method}`);
  };
  // stands in: the kernel, as said above.
  const call = handler as unknown as Call;
  return { call, calls };
}

const athensJob = (over: Row = {}): Row => ({
  job_id: "job-a",
  name: "Χάπια",
  trigger: { kind: "cron_expression", expression: "30 3 * * 0" },
  timezone: "Europe/Athens",
  origin_kind: "human",
  blueprint_sha256: "cd".repeat(32),
  delivery_channel: null,
  quiet_hours: null,
  missed_run_policy: "run_once",
  permissions: [],
  permissions_applied: true,
  enabled: true,
  last_run_utc: null,
  next_run_utc: "2027-03-28T01:00:00.000Z",
  consecutive_failures: 0,
  ...over,
});

const at = (value: string) => new SimClock(value);

describe("the view of the jobs", () => {
  it("puts the next three moments on the clock of the zone, also over the change to summer time", async () => {
    const { call } = kernelOf([athensJob()]);
    const page = await jobsViewOf(call, { language: "en" }, at("2027-03-27T12:00:00Z"));
    const [job] = page.items;
    expect(job?.next.map((moment) => moment.local)).toEqual([
      "2027-03-28 04:00",
      "2027-04-04 03:30",
      "2027-04-11 03:30",
    ]);
    expect(job?.schedule).toBe("every Sunday at 03:30");
  });

  it("shows a time that comes twice in autumn once, as it runs", async () => {
    // On 31 October 2027 the clocks of Athens go from 04:00 back to 03:00, so 03:30 comes twice.
    const { call } = kernelOf([athensJob()]);
    const page = await jobsViewOf(call, { language: "en" }, at("2027-10-30T12:00:00Z"));
    expect(page.items[0]?.next).toEqual([
      { local: "2027-10-31 03:30", utc: "2027-10-31T00:30:00.000Z" },
      { local: "2027-11-07 03:30", utc: "2027-11-07T01:30:00.000Z" },
      { local: "2027-11-14 03:30", utc: "2027-11-14T01:30:00.000Z" },
    ]);
  });

  it("shows no moment that the quiet hours of the job hold back", async () => {
    const daily = athensJob({
      trigger: { kind: "cron_expression", expression: "0 3,12 * * *" },
      quiet_hours: { start_local: "22:00", end_local: "08:00" },
    });
    const { call } = kernelOf([daily]);
    const page = await jobsViewOf(call, {}, at("2027-01-05T12:00:00Z"));
    expect(page.items[0]?.next.map(({ local }) => local)).toEqual([
      "2027-01-06 12:00",
      "2027-01-07 12:00",
      "2027-01-08 12:00",
    ]);
  });

  it("says since when a job is due that nobody has started, and says it of no other", async () => {
    const { call } = kernelOf([
      athensJob({ next_run_utc: "2027-03-21T01:30:00.000Z" }),
      athensJob({ job_id: "job-b", next_run_utc: "2027-03-21T01:30:00.000Z", enabled: false }),
      athensJob({ job_id: "job-c" }),
    ]);
    const { items } = await jobsViewOf(call, {}, at("2027-03-27T12:00:00Z"));
    expect(items.map(({ due_utc }) => due_utc)).toEqual(["2027-03-21T01:30:00.000Z", null, null]);
  });

  const line = (exec_id: string, status: string, scheduled_utc: string): Row => ({
    exec_id,
    job_id: "job-a",
    status,
    scheduled_utc,
    started_utc: scheduled_utc,
    tokens_used: null,
    summary: {},
    lease_epoch: 1,
  });

  it("links to no run for a reminder, which has none", async () => {
    const reminded = line("r1", "succeeded", "2027-03-14T01:30:00.000Z");
    const { call } = kernelOf([athensJob()], { "job-a": [reminded] });
    const [job] = (await jobsViewOf(call, {}, at("2027-03-27T12:00:00Z"))).items;
    expect(job?.last).toMatchObject({ exec_id: "r1", status: "succeeded", run_path: null });
    expect(job?.history[0]?.run_path).toBeNull();
  });

  it("finds the last run behind many moments that had none", async () => {
    const missed = Array.from({ length: 12 }, (_, day) =>
      line(
        `m${day}`,
        "skipped_missed",
        `2027-03-${String(26 - day).padStart(2, "0")}T01:30:00.000Z`,
      ),
    );
    const older = line("e1", "succeeded", "2027-02-01T01:30:00.000Z");
    const newer = line("e2", "failed", "2027-02-02T01:30:00.000Z");
    const { call } = kernelOf([athensJob()], { "job-a": [...missed, newer, older] });
    const [job] = (await jobsViewOf(call, {}, at("2027-03-27T12:00:00Z"))).items;
    expect(job?.history.every(({ run_path }) => run_path === null)).toBe(true);
    expect([job?.last?.exec_id, job?.last?.status]).toEqual(["e2", "failed"]);
  });

  it("a job whose zone no clock has is listed with its problem, and the others stand as usual", async () => {
    const { call } = kernelOf([
      athensJob({ timezone: "Mars/Base" }),
      athensJob({ job_id: "job-b" }),
    ]);
    const { items } = await jobsViewOf(call, {}, at("2027-03-27T12:00:00Z"));
    expect(items[0]?.problem).toContain("Mars/Base");
    expect([items[1]?.problem, items[1]?.next.length]).toEqual([null, 3]);
  });

  it("a kernel that goes away while it is asked is an error, and not a broken job", async () => {
    const { call } = kernelOf([athensJob()]);
    // stands in: a kernel that goes away between two calls of one answer. A real one cannot be made to go in that moment.
    const gone = (async (method: string, params: unknown) => {
      if (method === "cron.history") throw new Error("the kernel is gone");
      return call(method as never, params as never);
    }) as unknown as Call;
    await expect(jobsViewOf(gone, {}, at("2027-03-27T12:00:00Z"))).rejects.toThrow("gone");
  });

  it("says the last run with its link to the run, and counts the moments that were missed and what became of them", async () => {
    const history = [
      {
        exec_id: "e3",
        job_id: "job-a",
        status: "skipped_missed",
        scheduled_utc: "2027-03-21T00:30:00.000Z",
        started_utc: "2027-03-21T00:30:00.000Z",
        finished_utc: null,
        tokens_used: null,
        summary: { text: "" },
        delivery_status: "none",
        lease_epoch: 1,
      },
      {
        exec_id: "e2",
        job_id: "job-a",
        status: "succeeded",
        scheduled_utc: "2027-03-14T00:30:00.000Z",
        started_utc: "2027-03-14T00:30:01.000Z",
        finished_utc: "2027-03-14T00:30:05.000Z",
        tokens_used: 12,
        summary: { text: "Done" },
        delivery_status: "sent",
        lease_epoch: 1,
      },
    ];
    const { call } = kernelOf([athensJob()], { "job-a": history });
    const page = await jobsViewOf(call, { language: "en" }, at("2027-03-27T12:00:00Z"));
    const [job] = page.items;
    expect(job?.last?.exec_id).toBe("e2");
    expect(job?.last?.run_path).toBe("/runs/run-e2");
    expect(job?.last?.summary).toBe("Done");
    expect(job?.missed).toBe(1);
    expect(job?.history.map((line) => line.status)).toEqual(["skipped_missed", "succeeded"]);
    expect(job?.history[0]?.run_path).toBeNull();
  });

  it("says the rights of a job in their names, and that the kernel holds its runs to them", async () => {
    const granted = [{ permission: "fs_read", scopes: ["/work/notes"] }];
    const { call } = kernelOf([athensJob({ permissions: granted })]);
    const page = await jobsViewOf(call, { language: "en" }, at("2027-03-27T12:00:00Z"));
    const [job] = page.items;
    expect(job?.rights).toEqual(granted);
    expect(job?.rights_applied).toBe(true);
    // A kernel that does not say it is not taken to have said it.
    const { call: silent } = kernelOf([athensJob({ permissions_applied: undefined })]);
    const other = await jobsViewOf(silent, { language: "en" }, at("2027-03-27T12:00:00Z"));
    expect(other.items[0]?.rights_applied).toBe(false);
  });

  it("lists a job that cannot be read with its problem, and no moments", async () => {
    const { call } = kernelOf([]);
    const broken = {
      job_id: "job-b",
      name: "Σπασμένη",
      enabled: false,
      delivery_channel: null,
      problem: "the schedule is not a schedule",
    };
    // stands in: a kernel with a row that it cannot read. The real one refuses such a job, and only a damaged ledger holds one.
    const kernel = (async (method: string, params: unknown) =>
      method === "cron.list"
        ? { items: [], unreadable: [broken], next_cursor: null }
        : call(method as never, params as never)) as unknown as Call;
    const page = await jobsViewOf(kernel, { language: "el" }, at("2027-03-27T12:00:00Z"));
    expect(page.items).toEqual([
      expect.objectContaining({
        job_id: "job-b",
        name: "Σπασμένη",
        problem: "the schedule is not a schedule",
        next: [],
      }),
    ]);
  });
});

describe("the proposal and its yes", () => {
  it("refuses a sentence that it cannot read, with a sentence of its own", async () => {
    const { call } = kernelOf([]);
    const failed = proposeJobOf(
      call,
      {
        name: "Κάτι",
        when: "sometimes, whenever",
        text: "Πάρε τα χάπια",
        timezone: "Europe/Athens",
      },
      at("2026-12-26T10:00:00Z"),
    );
    await expect(failed).rejects.toMatchObject({ code: "ERR_INPUT_CRON" });
    await expect(failed).rejects.toThrow(/\S/);
  });

  it("shows the next moments and the schedule before anything is saved", async () => {
    const { call, calls } = kernelOf([]);
    const shown = await proposeJobOf(
      call,
      {
        name: "Χάπια",
        when: "κάθε Δευτέρα στις 9",
        text: "Πάρε τα χάπια",
        timezone: "Europe/Athens",
      },
      at("2026-12-26T10:00:00Z"),
    );
    expect(shown.schedule).toBe("κάθε Δευτέρα στις 09:00");
    expect(shown.next.map((moment) => moment.local)).toEqual([
      "2026-12-28 09:00",
      "2027-01-04 09:00",
      "2027-01-11 09:00",
    ]);
    expect(calls).toEqual([]);
  });

  it("refuses a yes whose moments are not the shown ones, and saves nothing", async () => {
    const { call, calls } = kernelOf([]);
    const failed = saveJobOf(
      call,
      {
        name: "Χάπια",
        when: "κάθε Δευτέρα στις 9",
        text: "Πάρε τα χάπια",
        timezone: "Europe/Athens",
        shown: ["2000-01-03T07:00:00.000Z"],
      },
      at("2026-12-26T10:00:00Z"),
    );
    await expect(failed).rejects.toMatchObject({ code: "ERR_STALE_PROPOSAL" });
    expect(calls).not.toContain("cron.register");
  });

  it("saves the moments that were shown, and the job then has its blueprint", async () => {
    const { call, calls } = kernelOf([]);
    const shown = await proposeJobOf(
      call,
      {
        name: "Χάπια",
        when: "κάθε Δευτέρα στις 9",
        text: "Πάρε τα χάπια",
        timezone: "Europe/Athens",
      },
      at("2026-12-26T10:00:00Z"),
    );
    const job = await saveJobOf(
      call,
      {
        name: "Χάπια",
        when: "κάθε Δευτέρα στις 9",
        text: "Πάρε τα χάπια",
        timezone: "Europe/Athens",
        shown: shown.next.map((moment) => moment.utc),
      },
      at("2026-12-26T10:00:00Z"),
    );
    expect(job).toMatchObject({ name: "Χάπια", origin_kind: "human", timezone: "Europe/Athens" });
    expect(calls).toEqual(expect.arrayContaining(["store.put_blob", "cron.register"]));
  });
});

describe("the resume of a paused job", () => {
  /** What the kernel was asked with, for a job that was paused on 1 March with its next moment on 7 March. */
  const resumed = async (over: Row, now: string): Promise<Row> => {
    const asked: Row[] = [];
    const { call } = kernelOf([athensJob({ enabled: false, ...over })]);
    // stands in: the kernel, for a pause of March 2027. What it is asked with is what this test is about.
    const kernel = (async (method: string, params: unknown) => {
      if (method !== "cron.resume") return call(method as never, params as never);
      asked.push(params as Row);
      return athensJob();
    }) as unknown as Call;
    await resumeJobOf(kernel, "job-a", at(now));
    expect(asked).toHaveLength(1);
    return asked[0] as Row;
  };

  it("plans from now on, so that the moments of the pause do not run", async () => {
    const asked = await resumed(
      { next_run_utc: "2027-03-07T01:30:00.000Z" },
      "2027-03-16T12:00:00Z",
    );
    expect(asked).toEqual({ job_id: "job-a", next_run_utc: "2027-03-21T01:30:00.000Z" });
  });

  it("refuses a timer whose time has passed, with a sentence", async () => {
    const once = { trigger: { kind: "once", at_utc: "2027-03-07T01:30:00.000Z" } };
    await expect(resumed(once, "2027-03-16T12:00:00Z")).rejects.toMatchObject({
      code: "ERR_INPUT_CRON",
      message: expect.stringContaining("has passed"),
    });
  });
});
