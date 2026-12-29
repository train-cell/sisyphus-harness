/**
 * A job that works by itself (plan §13, H9; M6.5 part O, point 1), over the real kernel and real processes: the lasting program looks at the
 * clock, starts one worker program for each execution, and the worker does a real run with a model that says what the test wants. What it
 * said stands in the history of the job and reaches the chat of the owner through the outbox of the kernel.
 */
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { SystemClock } from "@harness/cron";
import type { ContractTypes } from "@harness/protocol";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { REPLY_PREFIX } from "../../gateways/src/core/echo.ts";
import { ALERT_TARGET } from "../../gateways/src/whatsapp/alerts.ts";
import { startWhatsapp, type WhatsAppChannel } from "../../gateways/src/whatsapp/channel.ts";
import { subscribeAlerts } from "../../gateways/src/whatsapp/subscription.ts";
import { type FakeChannel, startFakeChannel } from "../../gateways/test/support/fake-channel.ts";
import { playedTransport } from "../../gateways/test/support/played-transport.ts";
import { setWhatsApp } from "../../gateways/test/whatsapp/support.ts";
import { says, text } from "../../runtime/test/support/replay.ts";
import { jobFolders } from "../src/daemon/jobs.ts";
import { workIn } from "../src/work/job-worker.ts";
import { type DaemonProcess, isGone, startDaemon, workersOf } from "./support/daemon-process.ts";
import { OneModel } from "./support/one-model.ts";
import { bash, Workshop, writes } from "./support/workshop.ts";

type Execution = ContractTypes["CronExecution"];

const OWNER_ID = "15555550100@s.whatsapp.net";
const OWNER_NUMBER = "15555550100";

let shop: Workshop;
let daemon: DaemonProcess | undefined;
let channel: FakeChannel | undefined;
let chat: WhatsAppChannel | undefined;

beforeEach(async () => {
  shop = await Workshop.open();
});

afterEach(async () => {
  await daemon?.kill();
  daemon = undefined;
  await chat?.close();
  chat = undefined;
  await channel?.close();
  channel = undefined;
  await shop.close();
});

/** The chat of the owner, which gets the alerts of the harness. */
async function openChat(): Promise<FakeChannel> {
  const opened = await startFakeChannel();
  channel = opened;
  await setWhatsApp(shop.at.owner, true);
  subscribeAlerts(shop.at.home, OWNER_NUMBER, new Date(Date.now() + 86_400_000).toISOString());
  chat = await startWhatsapp({
    kernel: shop.at.system,
    appHome: shop.at.home,
    env: { APP_GATEWAY_MODE: "mock" },
    clock: new SystemClock(),
    url: opened.url,
    transport: playedTransport(opened.url),
    account: "15555550199",
    ownerChat: OWNER_ID,
    rules: {
      allowed_senders: ["+1 555 555 0100"],
      groups_enabled: false,
      allowed_groups: [],
      mention: "@assistant",
      max_replies_per_minute: 500,
    },
    // stands in: the core's answer to a free text, because nobody writes to the assistant here.
    answer: async () => "",
    note: () => undefined,
    pauseMs: 20,
    subscriptions: { destinations: [OWNER_NUMBER], max_days: 30 },
  });
  return opened;
}

/** `cron task` with the yes given already. The answer is the job as the kernel keeps it. */
async function task(when: string, goal: string, ...more: string[]): Promise<string> {
  const said = await shop.cli(["cron", "task", when, goal, "--yes", "--json", ...more]);
  expect({ exit: said.exit, err: said.err }).toMatchObject({ exit: 0 });
  return (said.json() as { job_id: string }).job_id;
}

/** The newest execution of a job, once it has ended. */
async function endOf(job_id: string): Promise<Execution> {
  for (;;) {
    const [row] = await shop.at.system.call("cron.history", { job_id, limit: 1 });
    if (row !== undefined && row.status !== "running") return row;
    if (daemon?.child.exitCode !== null) throw new Error(`the program ended: ${daemon?.log()}`);
    await new Promise((done) => setTimeout(done, 100));
  }
}

const runOf = ({ exec_id }: Execution) =>
  shop.at.system.call("run.get", { run_id: `run-${exec_id}` });

/** Asks for one run of a job now, as the person does in the terminal. */
async function runNow(job_id: string): Promise<void> {
  expect(await shop.cli(["cron", "run", job_id])).toMatchObject({ exit: 0 });
}

/** The execution of a job that runs now, as soon as its run is there. */
async function runningOf(job_id: string): Promise<Execution> {
  for (;;) {
    const [row] = await shop.at.system.call("cron.history", { job_id, limit: 1 });
    const { runs } = await shop.at.system.call("run.list", { origin_id: "cron_run", limit: 10 });
    if (row !== undefined && runs.some(({ run_id }) => run_id === `run-${row.exec_id}`)) return row;
    if (daemon?.child.exitCode !== null) throw new Error(`the program ended: ${daemon?.log()}`);
    await new Promise((done) => setTimeout(done, 100));
  }
}

/** A model that waits in the middle of its answer until the test lets it go on. */
function gate(): { readonly sleep: () => Promise<void>; readonly open: () => void } {
  const { promise, resolve } = Promise.withResolvers<void>();
  return { sleep: () => promise, open: resolve };
}

describe("a job that works by itself", () => {
  it("the clock starts it: a real run with its model, and the answer is in the history and in the chat of the owner", async () => {
    const answer = "Σήμερα άλλαξαν τρία αρχεία.";
    const usage = { dialect: "openai", prompt_tokens: 10, completion_tokens: 5, cached_tokens: 0 };
    await shop.scene([{ ...says(text(answer)), usage }]);
    const phone = await openChat();
    daemon = await startDaemon(shop.env);
    const job_id = await task("in 1 minute", "Πες μου τι άλλαξε σήμερα", "--channel", ALERT_TARGET);

    const row = await endOf(job_id);
    expect(row).toMatchObject({
      status: "succeeded",
      delivery_status: "queued",
      tokens_used: 15,
      summary: { text: answer },
    });
    const run = await runOf(row);
    expect(run).toMatchObject({ state: "succeeded", contract: { mode: "plan" } });
    expect(run.contract.project.root).toBe(shop.root);
    // It is a run of the calendar and none of the person.
    const { runs } = await shop.at.system.call("run.list", { origin_id: "cron_run", limit: 10 });
    expect(runs.map(({ run_id }) => run_id)).toEqual([run.run_id]);

    const history = await shop.cli(["cron", "history", job_id]);
    expect(history.out).toContain(answer);
    await expect
      .poll(() => phone.arrived().map(({ chat_id, text }) => ({ chat_id, text })))
      .toEqual([{ chat_id: OWNER_NUMBER, text: expect.stringContaining(answer) }]);

    // The work of a job is no conversation of the person, so theirs does not go on with it.
    const mine = await shop.cli(["run", "Και μετά;", "--continue"]);
    expect(mine).toMatchObject({ exit: 2 });
    expect(mine.err).toContain("this project has no conversation yet");
  });

  it("a reminder that the owner asked for in the chat is started by the lasting program, and comes to the chat once", async () => {
    const phone = await openChat();
    daemon = await startDaemon(shop.env);
    const said = () => phone.arrived().map(({ text }) => text);
    const write = (message_id: string, words: string) =>
      phone.push({
        ...{ channel: "whatsapp", account: "15555550199", message_id, kind: "text", text: words },
        ...{ sender_id: OWNER_ID, chat_id: OWNER_ID, chat_kind: "private" },
        received_at: new Date().toISOString(),
      });
    write("WA-1", "θύμισέ μου σε 1 λεπτό να πάρω τηλέφωνο");
    await expect.poll(said).toContainEqual(expect.stringContaining("Απάντησε ναι"));
    write("WA-2", "ναι");
    await expect.poll(said).toContainEqual(expect.stringContaining("Κρατήθηκε"));

    const { items } = await shop.at.system.call("cron.list", { limit: 10 });
    const job_id = items[0]?.job_id ?? "";
    expect(await endOf(job_id)).toMatchObject({ status: "succeeded", delivery_status: "queued" });
    const reminder = `${REPLY_PREFIX}να πάρω τηλέφωνο`;
    await expect.poll(said).toContain(reminder);
    // It was for one moment, so it is over, and nothing brings it a second time.
    const [row, ...more] = await shop.at.system.call("cron.history", { job_id, limit: 10 });
    expect([row?.status, more]).toEqual(["succeeded", []]);
    expect(said().filter((text) => text === reminder)).toHaveLength(1);
  });

  it("one that changes files works in a copy, and what it changed waits as a patch while the project stays as it was", async () => {
    await shop.scene([writes("b.txt", "δύο\n"), says(text("Έγραψα το b.txt."))]);
    daemon = await startDaemon(shop.env);
    const job_id = await task("every day at 5", "Γράψε το b.txt", "--mode", "worktree");
    await runNow(job_id);

    const row = await endOf(job_id);
    expect(row).toMatchObject({
      status: "succeeded",
      delivery_status: "not_requested",
      summary: { changes: { files: 1, patch: expect.stringMatching(/^evidence:/) } },
    });
    expect(row.summary.text).toContain("Αλλαγές σε 1 αρχείο περιμένουν την έγκρισή σου.");
    const { patch = "" } = row.summary.changes as { patch?: string };
    const blob = { sha256: patch.slice("evidence://".length), project_id: "cron" };
    const { data_hex } = await shop.at.system.call("store.get_blob", blob);
    expect(Buffer.from(data_hex, "hex").toString("utf8")).toContain("+δύο");

    // The run knew the copy as its folder, under the name of the project.
    const { contract, session_id } = await runOf(row);
    expect(contract.project.root).toContain(`cron-${row.exec_id}`);
    const session = await shop.at.system.call("ledger.session_get", { session_id });
    expect(session).toMatchObject({
      ...{ surface: "cron", repo_root: shop.root, worktree_path: contract.project.root },
      project_id: contract.project.project_id,
    });
    expect(existsSync(shop.inProject("b.txt"))).toBe(false);
    expect(existsSync(contract.project.root)).toBe(false);
    expect(shop.git("status", "--porcelain")).toBe("");
    expect(shop.git("worktree", "list").trim().split("\n")).toHaveLength(1);
    const home = realpathSync(shop.at.home);
    expect(contract.project.root.startsWith(jobFolders(home))).toBe(true);
  });

  it("has no tool to ask the person in words: a conversation of a job takes no message, so nobody could answer", async () => {
    const model = await shop.scene([says(text("Έτοιμο."))]);
    expect(await shop.cli(["flags", "set", "tools.ask", "on"])).toMatchObject({ exit: 0 });
    daemon = await startDaemon(shop.env);
    const job_id = await task("every day at 5", "Πες μου τι άλλαξε");
    await runNow(job_id);
    expect(await endOf(job_id)).toMatchObject({ status: "succeeded" });
    const [first] = model.player.requests;
    expect(first?.request.tools.map(({ name }) => name)).not.toContain("ask");
  });

  it("a question of it waits for the person at another place, and their yes lets it go on", async () => {
    await shop.scene([bash("curl --version"), says(text("Τη ρώτησα και την έτρεξα."))]);
    daemon = await startDaemon(shop.env);
    const more = ["--mode", "worktree", "--deadline", "10"];
    const job_id = await task("every day at 5", "Δες το curl", ...more);
    await runNow(job_id);

    const code = await shop.questionCode();
    // Nobody hears an answer that comes after the last moment of the job.
    const [open] = (await shop.at.owner.call("trust.approval_list", {})).questions;
    expect(Date.parse(open?.approval.expires_at_utc ?? "") - Date.now()).toBeLessThan(600_000);
    expect(await shop.cli(["approve", code, "--yes"])).toMatchObject({ exit: 0 });
    const row = await endOf(job_id);
    expect(row).toMatchObject({
      status: "succeeded",
      summary: { text: "Τη ρώτησα και την έτρεξα." },
    });
  });

  it("whose model the owner has taken out of the settings begins no run and says so", async () => {
    await shop.scene([says(text("δεν θα ειπωθεί"))]);
    daemon = await startDaemon(shop.env);
    const job_id = await task("every day at 5", "Πες κάτι");
    const file = join(shop.at.home, "config", "models.json");
    const { default: _, providers } = JSON.parse(readFileSync(file, "utf8"));
    const [provider] = providers;
    const models = [{ ...provider.models[0], id: "another-model" }];
    shop.models({ default: "replay/another-model", providers: [{ ...provider, models }] });
    await runNow(job_id);

    const row = await endOf(job_id);
    expect(row).toMatchObject({ status: "failed", summary: { reason: "model" } });
    expect(row.summary.text).toContain("το μοντέλο της δεν υπάρχει στις ρυθμίσεις");
    const { runs } = await shop.at.system.call("run.list", { origin_id: "cron_run", limit: 10 });
    expect(runs).toEqual([]);
  });

  it("begins no run while another model than its own is in the memory of the server", async () => {
    await shop.scene([says(text("δεν θα ειπωθεί"))]);
    const server = new OneModel("chat:30b");
    try {
      shop.models(await server.settings());
      daemon = await startDaemon(shop.env);
      const job_id = await task("every day at 5", "Πες κάτι");
      await runNow(job_id);
      // The log of the program and its status say what the job waits for.
      const why = '"waits_for":["loaded_model"]';
      await expect.poll(() => daemon?.log(), { timeout: 60_000 }).toContain(why);
      const status = await shop.cli(["daemon", "status", "--json"]);
      expect(status.json()).toMatchObject({ scheduler: { next: { waits_for: ["loaded_model"] } } });
      const { runs } = await shop.at.system.call("run.list", { origin_id: "cron_run", limit: 10 });
      expect([runs, server.times("/v1/chat/completions")]).toEqual([[], 0]);
      server.loaded = [];
      expect(await endOf(job_id)).toMatchObject({ status: "succeeded" });
      expect(server.times("/v1/chat/completions")).toBeGreaterThan(0);
    } finally {
      await server.close();
    }
  });

  it("has a conversation in which only it works: a person hears that at once, and no run and no fork begins there", async () => {
    await shop.scene([says(text("Έγινε."))]);
    daemon = await startDaemon(shop.env);
    const job_id = await task("every day at 5", "Πες κάτι");
    await runNow(job_id);
    const { run_id, session_id } = await runOf(await endOf(job_id));
    // The kernel would refuse such a run every tool, and the person would only see that nothing works.
    await shop.modelSays([bash("ls"), says(text("Συνέχισα."))]);
    for (const words of [
      ["run", "--session", session_id, "συνέχισε"],
      ["fork", run_id],
    ]) {
      const said = await shop.cli(words);
      expect(said, words[0]).toMatchObject({ exit: 2 });
      expect(said.err).toContain("this is the conversation of a job");
      expect(said.err).toContain("cron history");
    }
    const { runs } = await shop.at.system.call("run.list", { limit: 10 });
    expect(runs.map((run) => run.run_id)).toEqual([run_id]);
    const { sessions } = await shop.at.system.call("ledger.session_list", { limit: 10 });
    expect(sessions).toHaveLength(1);
  });

  it("goes on when the lasting program is killed, and the next one hears its end and its answer", async () => {
    const held = gate();
    const answer = "Η απάντηση ήρθε αργά.";
    await shop.scene([says(text(answer, 1_000))], { sleep: held.sleep });
    daemon = await startDaemon(shop.env);
    const job_id = await task("every day at 5", "Πες κάτι αργά");
    await runNow(job_id);
    const row = await runningOf(job_id);
    const [worker = 0] = workersOf(daemon);
    await daemon.kill();
    held.open();
    await expect.poll(async () => (await runOf(row)).state).toBe("succeeded");

    daemon = await startDaemon(shop.env);
    expect(await endOf(job_id)).toMatchObject({
      ...{ exec_id: row.exec_id, status: "succeeded", summary: { text: answer } },
      lease_epoch: row.lease_epoch + 1,
    });
    await isGone(worker);
  });

  it("goes on when the lasting program is stopped, which ends at once and leaves nothing of itself", async () => {
    const held = gate();
    const answer = "Η απάντηση ήρθε μετά τη διακοπή.";
    await shop.scene([says(text(answer, 1_000))], { sleep: held.sleep });
    daemon = await startDaemon(shop.env);
    const job_id = await task("every day at 5", "Πες κάτι μετά");
    await runNow(job_id);
    const row = await runningOf(job_id);
    const program = daemon.child;
    const [worker = 0] = workersOf(daemon);
    // The worker is in the middle of its work, and not on its way to it.
    await expect.poll(async () => (await runOf(row)).state, { timeout: 60_000 }).toBe("running");
    expect(await shop.cli(["daemon", "stop"])).toMatchObject({ exit: 0 });
    // The lock says that it has let go of the home. Whether the program is gone is another question.
    await expect.poll(() => program.exitCode, { timeout: 20_000 }).toBe(0);
    expect((await runOf(row)).state).toBe("running");
    held.open();
    await expect.poll(async () => (await runOf(row)).state).toBe("succeeded");

    daemon = await startDaemon(shop.env);
    const ended = await endOf(job_id);
    expect(ended).toMatchObject({ exec_id: row.exec_id, summary: { text: answer } });
    await isGone(worker);
  });
});

describe("the line that the scheduler sends", () => {
  const contract = {
    ...{ run_id: "run-1", session_id: "sess-1", base_revision: null, contract_revision: 1 },
    project: { project_id: "p", root: "/Users/example/alpha", display_name: "Άλφα" },
    goal: "Πες κάτι",
    acceptance_checks: [
      { check_id: "c", kind: "person", description: "d", target: "t", required: false },
    ],
    ...{ mode: "plan", editable_scope: [], tool_classes: ["read"], caps: {} },
    privacy: { local_only: true, allowed_providers: [] },
  };
  const work = {
    ...{ format: "cron_work/1", contract, model_profile: "route-1" },
    ...{ worktree: null, repo_root: "/Users/example/alpha" },
  };

  it("is read as it is, and anything else is refused", () => {
    expect(workIn(`${JSON.stringify(work)}\n`)).toEqual(work);
    const elsewhere = { ...contract, project: { ...contract.project, root: "/Users/example/b" } };
    for (const wrong of [
      ...["", "x", "null", "[]", "1"],
      JSON.stringify({ ...work, format: "cron_work/2" }),
      JSON.stringify({ ...work, model_profile: 7 }),
      JSON.stringify({ ...work, repo_root: undefined }),
      JSON.stringify({ ...work, more: true }),
      JSON.stringify({ ...work, contract: { ...contract, goal: 7 } }),
      // The folder of the run is the one of the work.
      JSON.stringify({ ...work, contract: elsewhere }),
      JSON.stringify({ ...work, worktree: "/Users/example/b" }),
    ])
      expect(() => workIn(wrong), wrong).toThrow();
  });
});
