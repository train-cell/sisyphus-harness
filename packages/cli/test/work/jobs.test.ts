/**
 * The jobs of the settings page (plan §13, H9): the next three moments of a job on the clock of its zone, also over the change to summer
 * time; the last run and the moments that were missed; the rights of a job, which the kernel says are not applied yet; a proposal that is
 * refused with its sentence; and a yes that saves only the moments that were shown. The kernel is a fake here: it answers the four methods
 * that the page reads and writes, and each answer has the shape of the contract.
 */

import { type Call, SimClock } from "@harness/cron";
import { describe, expect, it } from "vitest";
import { jobsViewOf, proposeJobOf, saveJobOf } from "../../src/work/jobs.ts";

type Row = Record<string, unknown>;

/** A kernel that keeps the jobs and the executions it is given, and answers as the contract says. */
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
    if (method === "store.put_blob") return { sha256: "ab".repeat(32) };
    if (method === "cron.register") {
      const job = {
        ...input,
        job_id: `job-${registered.length + 1}`,
        enabled: true,
        last_run_utc: null,
        asked_utc: null,
        consecutive_failures: 0,
        permissions_applied: false,
      };
      registered.push(job);
      return job;
    }
    throw new Error(`the fake kernel has no method ${method}`);
  };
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
  permissions_applied: false,
  enabled: true,
  last_run_utc: null,
  next_run_utc: "2027-03-28T01:00:00.000Z",
  asked_utc: null,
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

  it("says the rights of a job in their names, and that the kernel does not apply them yet", async () => {
    const granted = [{ permission: "fs_read", scopes: ["/work/notes"] }];
    const { call } = kernelOf([athensJob({ permissions: granted })]);
    const page = await jobsViewOf(call, { language: "en" }, at("2027-03-27T12:00:00Z"));
    const [job] = page.items;
    expect(job?.rights).toEqual(granted);
    expect(job?.rights_applied).toBe(false);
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
