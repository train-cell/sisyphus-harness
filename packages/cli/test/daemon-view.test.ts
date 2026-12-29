/**
 * `daemon status` with something to tell (plan §13, point 5, R20): which job ran last and how it ended, which comes next and when, how many questions
 * wait for the person and where each of them is answered. The kernel, the lasting program, its worker and the questions are the real ones.
 * stands in: the replay server, for a real model, which would cost money.
 */
import { writeFileSync } from "node:fs";
import type { SiteDaemon } from "@harness/bff";
import { SystemClock } from "@harness/cron";
import { afterAll, beforeAll, expect, it } from "vitest";
import { askOwner } from "../../gateways/src/core/questions.ts";
import { submit } from "../../runtime/test/support/kernel-run.ts";
import { args, call, calls, closeReplays, says, text } from "../../runtime/test/support/replay.ts";
import { localTime } from "../src/show/look.ts";
import { projectId } from "../src/work/project.ts";
import { Changes, RULE, ruleOf } from "./support/changes.ts";
import { type DaemonProcess, startDaemon } from "./support/daemon-process.ts";
import { TwoPlaces } from "./support/two-places.ts";
import { Workshop } from "./support/workshop.ts";

const GREEK = { LANG: "el_GR.UTF-8" };
let shop: Workshop;
let places: TwoPlaces;
let daemon: DaemonProcess | undefined;

beforeAll(async () => {
  shop = await Workshop.open({ keepsSecrets: true });
  places = new TwoPlaces(shop);
  expect((await shop.cli(["flags", "set", "tools.schedule", "on"])).exit).toBe(0);
});
afterAll(async () => {
  await daemon?.kill();
  await places.close();
  await closeReplays();
  await shop.close();
});

const status = async (): Promise<SiteDaemon> =>
  (await shop.cli(["daemon", "status", "--json"])).json() as SiteDaemon;
const lines = async (env = {}) =>
  (await shop.cli(["daemon", "status"], { env: { ...shop.env, ...env } })).out;

async function add(name: string, when: string, more: string[] = []): Promise<string> {
  const words = ["cron", "add", when, "--does", `Πάρε: ${name}`, "--name", name, "--yes", ...more];
  const said = await shop.cli([...words, "--tz", "Europe/Athens", "--json"]);
  expect(said).toMatchObject({ exit: 0 });
  return (said.json() as { job_id: string }).job_id;
}

it("says that no job is there, and nothing that waits, while nothing is", async () => {
  expect(await status()).toMatchObject({
    ...{ running: false, since: null, pid: null },
    scheduler: { on: false, jobs: 0, at_work: [], last: null, next: null, unreadable: 0, said: [] },
    waiting: { count: 0, questions: [], changes: [], deliveries: 0, jobs: [] },
  });
  expect(await lines()).toContain("jobs: none (cron add makes one)");
  expect(await lines()).toContain("waits for you: nothing");
  expect(await lines(GREEK)).toContain("σε περιμένει: τίποτα");
});

it("says which job ran last and how it ended, and which comes next and when", async () => {
  const daily = await add("Χάπια", "every day at 8");
  const yearly = await add("Εφορία", "every monday at 9");
  // While no program runs, no job begins, and the status says how to change that.
  const before = await status();
  expect(before.scheduler).toMatchObject({ on: false, jobs: 2, last: null });
  expect(await lines()).toContain("none begins by itself while the program does not run");
  expect(await lines()).toContain("last: none has run yet");

  daemon = await startDaemon(shop.env);
  expect(await shop.cli(["cron", "run", yearly])).toMatchObject({ exit: 0 });
  await expect
    .poll(async () => (await status()).scheduler.last, { timeout: 30_000 })
    .toMatchObject({ job_id: yearly, name: "Εφορία", status: "succeeded" });
  const now = await status();
  expect(now).toMatchObject({ running: true, pid: daemon.child.pid });
  expect(Date.parse(now.since ?? "")).toBeLessThanOrEqual(Date.now());
  expect(now.scheduler).toMatchObject({ on: true, at_work: [], last: { run_path: null } });
  // The next one is the first of all jobs, on the clock of the job.
  const [job] = (await shop.at.owner.call("cron.list", { limit: 50 })).items.filter(
    ({ job_id }) => job_id === daily,
  );
  expect(now.scheduler.next).toMatchObject({
    ...{ job_id: daily, name: "Χάπια" },
    at: { local: expect.stringMatching(/ 08:00/), utc: job?.next_run_utc },
  });
  const [english, greek] = [await lines(), await lines(GREEK)];
  expect(english).toContain(`last: "Εφορία", done, ${now.scheduler.last?.at.local}`);
  expect(english).toContain(`next: "Χάπια", ${now.scheduler.next?.at.local}`);
  expect(greek).toContain(`τελευταία: «Εφορία», ολοκληρώθηκε, ${now.scheduler.last?.at.local}`);
  expect(greek).toContain(`επόμενη: «Χάπια», ${now.scheduler.next?.at.local}`);
  // The job has no channel, so its words stand here.
  const at = now.scheduler.last?.at.local;
  expect(now.scheduler.said).toEqual([
    { job_id: yearly, name: "Εφορία", at: now.scheduler.last?.at, text: "Πάρε: Εφορία" },
  ]);
  expect(english).toContain(`reminder: "Πάρε: Εφορία", ${at}`);
  expect(greek).toContain(`υπενθύμιση: «Πάρε: Εφορία», ${at}`);

  // A paused job comes next no more.
  expect(await shop.cli(["cron", "pause", daily])).toMatchObject({ exit: 0 });
  expect((await status()).scheduler.next).toMatchObject({ job_id: yearly });

  // The words of a job with a channel go there, and are not said twice.
  const sent = await add("Κλήση", "every day at 7", ["--channel", "whatsapp"]);
  expect(await shop.cli(["cron", "run", sent])).toMatchObject({ exit: 0 });
  await expect
    .poll(async () => (await status()).scheduler.last, { timeout: 30_000 })
    .toMatchObject({ job_id: sent, status: "succeeded" });
  expect((await status()).scheduler.said.map(({ name }) => name)).toEqual(["Εφορία"]);
  expect(await shop.cli(["cron", "pause", sent])).toMatchObject({ exit: 0 });
});

it("says why a job has not begun although its time has come, in the program's log too", async () => {
  await shop.scene([says(text("Εντάξει."))]);
  writeFileSync(shop.inProject("a.txt"), "ένα\n");
  const words = ["cron", "command", "every monday at 10", "--name", "Δες", "--", "cat a.txt"];
  const made = await shop.cli(words, { isTerminal: true, replies: [["Save this job?", "y"]] });
  expect(made, made.err).toMatchObject({ exit: 0 });
  const { items } = await shop.at.owner.call("cron.list", { limit: 50 });
  const jobOf = (name: string) => items.find((one) => one.name === name)?.job_id ?? "";
  // A run of the person goes first, so the job waits for its end.
  await submit(shop.at.system, "run-first", {
    project: { project_id: projectId(shop.root), root: shop.root, display_name: "Έργο" },
  });
  // A reminder is only sent, so it goes out beside that run.
  const earlier = (await status()).scheduler.said[0]?.at.utc;
  // Held still for a moment, so that it cannot be faster than the look: nothing holds the reminder back, and nothing is told to.
  daemon?.child.kill("SIGSTOP");
  try {
    expect(await shop.cli(["cron", "run", jobOf("Εφορία")])).toMatchObject({ exit: 0 });
    expect((await status()).scheduler.next).toMatchObject({
      ...{ job_id: jobOf("Εφορία"), waits_for: [] },
    });
  } finally {
    daemon?.child.kill("SIGCONT");
  }
  await expect
    .poll(async () => (await status()).scheduler.said[0]?.at.utc, { timeout: 30_000 })
    .not.toBe(earlier);
  expect(await shop.cli(["cron", "run", jobOf("Δες")])).toMatchObject({ exit: 0 });
  expect((await status()).scheduler.next).toMatchObject({
    ...{ job_id: jobOf("Δες"), waits_for: ["foreground"] },
  });
  expect(await lines()).toContain("    it waits: one of your runs works");
  expect(await lines(GREEK)).toContain("    περιμένει: δουλεύει μια δική σου εκτέλεση");
  await expect.poll(() => daemon?.log()).toContain('"what":"job_waits"');

  const before = await status();
  expect(await shop.cli(["cancel", "run-first"])).toMatchObject({ exit: 0 });
  await expect
    .poll(async () => (await status()).scheduler.last?.at.utc)
    .not.toBe(before.scheduler.last?.at.utc);
  expect((await status()).scheduler.next).toMatchObject({ waits_for: [] });
});

it("says how many questions wait for the person, and where each kind of them is answered", async () => {
  const values = { name: "Τι άλλαξε", when: "κάθε μέρα στις 8", kind: "look", text: "Δες" };
  await shop.scene([says(text("Έτοιμο."))]);
  await places.model([calls(call("c1", "schedule"), args(values)), says(text("Εντάξει."))]);
  await places.ran(["Θύμισέ μου.", "-m", "accept-edits"]);
  const [question] = (await shop.at.owner.call("trust.approval_list", {})).questions;
  const about = { reason: "unsure_delivery", channel: "whatsapp", chat_id: "chat-1" } as const;
  await askOwner(
    shop.at.system,
    { ...about, reply_key: "reply-1", index: 0, attempt: 1 },
    "Έτοιμο",
    new SystemClock(),
  );
  const changes = await Changes.in(shop);
  await changes.propose("cand-status", RULE, ruleOf("Κράτα τον κλάδο."));
  await changes.decide("cand-status", "accept");
  await changes.step("promotion.start_shadow", "cand-status", projectId(shop.root));

  const { waiting } = await status();
  expect(waiting).toEqual({
    count: 3,
    questions: [
      {
        code: question?.short_code,
        summary: question?.approval.summary,
        expires_at_utc: question?.approval.expires_at_utc,
        run_id: question?.approval.run_id ?? null,
      },
    ],
    changes: ["cand-status"],
    deliveries: 1,
    jobs: [],
  });
  const [english, greek] = [await lines(), await lines(GREEK)];
  expect(english).toContain("waits for you: 3");
  expect(english).toContain(`approve ${question?.short_code} or deny ${question?.short_code}`);
  expect(english).toContain(`Until ${localTime(question?.approval.expires_at_utc ?? "")}`);
  expect(english).toContain("1 change of the harness itself. Here: evolve.");
  expect(english).toContain("1 message of which nobody knows whether they arrived");
  expect(greek).toContain("σε περιμένουν: 3");
  expect(greek).toContain("gateway questions");

  expect(await shop.cli(["deny", question?.short_code ?? ""])).toMatchObject({ exit: 0 });
  expect((await status()).waiting).toMatchObject({ count: 2, questions: [] });
});

it("what the program has done stays there after its end, and a killed one is not called running", async () => {
  await daemon?.kill();
  await expect.poll(async () => (await status()).running).toBe(false);
  expect(await status()).toMatchObject({
    ...{ pid: null, since: null },
    scheduler: { on: false, last: { name: "Δες", status: "succeeded" } },
    channels: [{ running: false, pid: null }],
  });
});
