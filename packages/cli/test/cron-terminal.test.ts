/**
 * `cron` in the terminal over the real kernel: the list, a job that is saved only after a yes, and its pause, resume, run and history
 * (plan H9, §13, docs/guides/CRON.md). Nothing here starts a run: a run is asked for and the scheduler starts it.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  kernelBinary,
  killKernel,
  removeHomes,
} from "../../protocol/test/client/support/real-kernel.ts";
import { type KernelHome, kernelHome } from "../../runtime/test/support/kernel-run.ts";
import { cli, type Reply } from "./support/terminal.ts";

let at: KernelHome;
let env: Record<string, string>;
const greek = { LANG: "el_GR.UTF-8" };
/** With `replies` a person sits at the terminal. */
const run = (
  words: string[],
  more: { replies?: readonly Reply[]; env?: Record<string, string> } = {},
) =>
  cli(words, {
    env: { ...env, ...more.env },
    ...(more.replies === undefined ? {} : { isTerminal: true, replies: more.replies }),
  });
const both = (said: { out: string; err: string }) => `${said.out}${said.err}`;

beforeAll(async () => {
  at = await kernelHome();
  env = { APP_HOME: at.home, HARNESS_KERNEL_BIN: kernelBinary() };
});

afterAll(async () => {
  at.system.close();
  at.owner.close();
  await killKernel(at.kernel);
  await removeHomes();
});

describe("cron in the terminal", () => {
  it("says that there are no jobs, and as JSON an empty list", async () => {
    expect(await run(["cron"])).toMatchObject({ exit: 0, out: "no jobs\n" });
    const asJson = await run(["cron", "--json"]);
    expect({ exit: asJson.exit, json: asJson.json() }).toEqual({ exit: 0, json: [] });
  });

  it("shows the schedule, the zone, the next moments and what the job says, and saves nothing without a yes", async () => {
    const shown = await run(
      [
        "cron",
        "add",
        "κάθε Δευτέρα στις 9",
        "--name",
        "χάπια",
        "--does",
        "Πάρε τα χάπια",
        "--tz",
        "Europe/Athens",
      ],
      { replies: [["Save this job?", "όχι"]] },
    );
    const text = both(shown);
    expect(text).toContain("κάθε Δευτέρα στις 09:00");
    expect(text).toContain("Europe/Athens");
    expect(text).toContain("Πάρε τα χάπια");
    expect(text).toMatch(/Next: \d{4}-\d{2}-\d{2} 09:00/);
    expect(text).toContain("none: it only says its text");
    // Without a channel nobody is called, and the person hears it before the yes.
    expect(text).toContain("Answer to: only its history, daemon status and the first page");
    expect(text).toContain("nothing was saved");
    expect(shown.exit).toBe(0);
    const after = await run(["cron", "--json"]);
    expect(after.json()).toEqual([]);
  });

  it("with --yes it saves the job, and the list shows it with its state and its next moment", async () => {
    const saved = await run([
      "cron",
      "add",
      "κάθε Δευτέρα στις 9",
      "--name",
      "χάπια",
      "--does",
      "Πάρε τα χάπια",
      "--tz",
      "Europe/Athens",
      "--yes",
      "--json",
    ]);
    expect(saved.exit).toBe(0);
    const job = saved.json() as { job_id: string; name: string };
    expect(job).toMatchObject({ name: "χάπια" });
    const listed = (await run(["cron", "--json"])).json() as {
      job_id: string;
      state: string;
      next: string | null;
    }[];
    expect(listed).toEqual([
      expect.objectContaining({ job_id: job.job_id, state: "ενεργή", next: expect.any(String) }),
    ]);
    // A person reads the whole list in the language of the terminal, whatever language the job has.
    const [english, inGreek] = [await run(["cron"]), await run(["cron"], { env: greek })];
    expect(english.out).toMatch(/active.*χάπια\n.*every Monday at 09:00/u);
    expect(english.out).not.toMatch(/ενεργή|κάθε/u);
    expect(inGreek.out).toMatch(/ενεργή/u);
  });

  it("refuses a wish that cannot be kept, with the reason and a way on, and saves nothing", async () => {
    const refused = await run([
      "cron",
      "add",
      "κάθε 45 λεπτά",
      "--name",
      "άλλο",
      "--does",
      "x",
      "--yes",
    ]);
    expect(refused.exit).not.toBe(0);
    expect(both(refused)).toContain("45");
    const names = ((await run(["cron", "--json"])).json() as { name: string }[]).map(
      ({ name }) => name,
    );
    expect(names).toEqual(["χάπια"]);
  });

  it("pauses, resumes, asks for one run and shows the history of a job, in Greek and in English", async () => {
    const job = (await run(["cron", "--json"])).json() as { job_id: string }[];
    const id = job[0]?.job_id ?? "";
    const paused = await run(["cron", "pause", id], { env: greek });
    expect(paused).toMatchObject({ exit: 0 });
    expect(paused.out).toContain("σε παύση");
    const listed = (await run(["cron", "--json"])).json() as { state: string }[];
    expect(listed[0]?.state).toBe("σε παύση");

    const resumed = await run(["cron", "resume", id]);
    expect(resumed).toMatchObject({ exit: 0 });
    expect(resumed.out).toContain("runs again from now on");

    const asked = await run(["cron", "run", id]);
    expect(asked).toMatchObject({ exit: 0 });
    expect(asked.out).toContain("is asked to run once");
    // No lasting program runs in this test: the run is asked for, and nothing starts it yet, which the answer says.
    expect(asked.out).toContain("daemon start");

    const history = await run(["cron", "history", id], { env: greek });
    expect({ exit: history.exit, out: history.out }).toEqual({
      exit: 0,
      out: "δεν έχει τρέξει ακόμη\n",
    });
    const historyJson = await run(["cron", "history", id, "--json"]);
    expect(historyJson.json()).toEqual([]);
  });

  it("refuses an offer, and a job that the kernel does not know, with their codes", async () => {
    for (const action of ["pause", "resume", "run"]) {
      const offer = await run(["cron", action, "offer:none", "--json"]);
      expect(offer.exit).not.toBe(0);
      expect(offer.json()).toMatchObject({ error: { code: "ERR_CRON_OFFER" } });
    }
    const unknown = await run(["cron", "pause", "job-none", "--json"]);
    expect(unknown.exit).not.toBe(0);
    expect(unknown.json()).toMatchObject({ error: { code: "ERR_NOT_FOUND" } });
  });

  it("asks for what a command needs, in English and in Greek", async () => {
    const add = await run(["cron", "add", "κάθε μέρα στις 9"]);
    expect(add.exit).toBe(2);
    expect(add.err).toContain("cron add needs --does");
    const pause = await run(["cron", "pause"], { env: greek });
    expect(pause.exit).toBe(2);
    expect(pause.err).toContain("cron pause χρειάζεται");
  });
});

describe("cron in the terminal: what the person sees and picks", () => {
  /** The ID of the one job with this name, as `cron --json` lists it. */
  const idOf = async (name: string): Promise<string> => {
    const jobs = (await run(["cron", "--json"])).json() as { job_id: string; name: string }[];
    const found = jobs.filter((job) => job.name === name);
    expect(found).toHaveLength(1);
    return found[0]?.job_id ?? "";
  };

  it("shows the proposal before it saves, also with --yes: what the yes lets through is what the person saw", async () => {
    const added = await run(
      ["cron", "add", "κάθε μέρα στις 9", "--does", "Πάρε τα χάπια", "--yes"],
      {
        env: greek,
      },
    );
    expect(added.exit).toBe(0);
    const shown = added.err.indexOf("Πρόγραμμα:");
    expect(shown).toBeGreaterThanOrEqual(0);
    expect(shown).toBeLessThan(added.out.indexOf("αποθηκεύτηκε"));
    expect(added.err).toContain("Επόμενα:");
    expect(added.err).toContain("Πάρε τα χάπια");
  });

  it("picks the one job that a short ID starts, and the whole ID is always enough", async () => {
    await run(["cron", "add", "κάθε Τρίτη στις 10", "--does", "Φόρτισε το ρολόι", "--yes"]);
    const id = await idOf("Φόρτισε το ρολόι");
    const paused = await run(["cron", "pause", id.slice(0, 8), "--json"]);
    expect(paused.exit).toBe(0);
    expect(paused.json()).toMatchObject({ job_id: id, enabled: false });
    expect((await run(["cron", "resume", id])).exit).toBe(0);
  });

  it("answers the state that the kernel has now, when somebody else changed the job a moment ago", async () => {
    await run(["cron", "add", "κάθε Πέμπτη στις 8", "--does", "Νερό", "--yes"]);
    const id = await idOf("Νερό");
    const { calendarOf } = await import("../src/gateway/calendar.ts");
    const other = await calendarOf(at.system, at.home);
    await other.pause(id);
    const resumed = await run(["cron", "resume", id]);
    expect(resumed.exit).toBe(0);
    expect(resumed.out).toContain("runs again from now on");
    expect(await idOf("Νερό")).toBe(id);
  });
});
