/**
 * What `cron` puts on a terminal, from the real shapes of the service (plan H9, §13): a name or a text that somebody else wrote does not
 * hide, turn or stretch a line; the offers stand apart from the jobs; a short ID picks its job when only one job has it; a run is written
 * in the words and the local time of the person.
 */
import type { HistoryLine, JobLine } from "@harness/cron";
import { zoneOf } from "@harness/cron";
import { describe, expect, it } from "vitest";
import { historyRows, historyText, jobLineText, listText, pickJob } from "../src/cron/render.ts";
import { cronWordsOf } from "../src/cron/words.ts";

const en = cronWordsOf("en");
const el = cronWordsOf("el");

const job = (job_id: string, name: string, extra: Partial<JobLine> = {}): JobLine => ({
  job_id,
  name,
  job: null,
  schedule: "every day at 09:00",
  state: "active",
  next: "2026-12-27 09:00",
  is_over: false,
  notes: [],
  problem: null,
  ...extra,
});

describe("the line of a job, from a name that somebody else wrote", () => {
  it("has no direction mark, no control sign, and one line of at most 80 letters for the name", () => {
    const hostile = `Πάρε\u202Eτα\u0007 χάπια\n${"χ".repeat(300)}`;
    const text = jobLineText(job("job-1", hostile), en);
    expect(text).not.toContain("\u202E");
    expect(text).not.toContain("\u0007");
    const [head] = text.split("\n");
    const name = (head ?? "").split("  ").at(-1) ?? "";
    expect([...name].length).toBeLessThanOrEqual(80);
    expect(name.endsWith("…")).toBe(true);
  });
});

describe("a moment that nobody began", () => {
  const waiting = (minutes: number) =>
    job("job-1", "Νερό", {
      job: {
        next_run_utc: new Date(Date.now() - minutes * 60_000).toISOString(),
      } as JobLine["job"],
    });

  it("is told as over in both languages, and one that is still to come is not", () => {
    expect(jobLineText(waiting(20), en)).toContain("This moment is over");
    expect(jobLineText(waiting(20), el)).toContain("Αυτή η στιγμή πέρασε");
    expect(jobLineText(waiting(0), en)).not.toContain("This moment is over");
    expect(jobLineText(waiting(-20), en)).not.toContain("This moment is over");
  });
});

describe("the list of the terminal", () => {
  it("shows the jobs first, and the offers in a section of their own, which says that they run nothing", () => {
    const offer = job("offer:alpha", "Άλφα", {
      state: "offered, not registered",
      schedule: null,
      next: null,
    });
    const text = listText([offer, job("job-1", "Ω δουλειά")], en);
    const lines = text.split("\n");
    const heading = lines.indexOf(en.offers);
    expect(heading).toBeGreaterThan(0);
    expect(lines.findIndex((line) => line.startsWith("job-1"))).toBeLessThan(heading);
    expect(lines.findIndex((line) => line.startsWith("offer:alpha"))).toBeGreaterThan(heading);
  });
});

describe("the runs of a job", () => {
  it("are written in the words and the local time of the person, and cleaned like a name", () => {
    const rows: HistoryLine[] = [
      {
        execution: {
          scheduled_utc: "2026-12-26T07:00:00.000Z",
          status: "succeeded",
          summary: { text: "Πάρε\u202E τα χάπια" },
        } as never,
        at: "2026-12-26 02:00",
        status: "done",
        text: "Πάρε\u202E τα χάπια",
      },
    ];
    const [row] = historyRows(rows, "el", zoneOf("Europe/Athens"));
    expect(row).toEqual({ at: "2026-12-26 09:00", status: "ολοκληρώθηκε", text: "Πάρε τα χάπια" });
    expect(historyText([row as never], el)).toBe("2026-12-26 09:00  ολοκληρώθηκε  Πάρε τα χάπια");
  });
});

describe("a short ID", () => {
  const lines = [
    job("job-abc123", "Πρώτη"),
    job("job-abd999", "Δεύτερη"),
    job("offer:job-abc", "Προσφορά", { state: "offered, not registered" }),
  ];

  it("picks the one job that it starts, and the whole ID is always enough", () => {
    expect(pickJob(lines, "job-abc", en)).toBe("job-abc123");
    expect(pickJob(lines, "job-abc123", en)).toBe("job-abc123");
  });

  it("is refused when it starts more than one job, with the IDs that it could mean", () => {
    expect(() => pickJob(lines, "job-ab", en)).toThrow(/job-abc123, job-abd999/);
  });

  it("passes on what is no job of this list, so that the kernel names the reason", () => {
    expect(pickJob(lines, "offer:job-abc", en)).toBe("offer:job-abc");
    expect(pickJob(lines, "job-none", en)).toBe("job-none");
  });
});
