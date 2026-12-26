/**
 * The whole lasting program after a sleep (plan §13, R9, R10, R12), with its channel program, its jobs and a question that expires meanwhile. All
 * programs and the kernel are the real ones. The computer does not sleep here: the lasting program is stopped with SIGSTOP and goes on with SIGCONT,
 * which it sees in the same way, as looks that did not come.
 * stands in: the servers of WhatsApp, by the played transport and the fake channel, because no test may reach the real ones.
 */
import { CronService, parseBlueprint, SystemClock } from "@harness/cron";
import { afterEach, beforeEach, expect, it } from "vitest";
import { subscribeAlerts } from "../../gateways/src/whatsapp/subscription.ts";
import { submit } from "../../runtime/test/support/kernel-run.ts";
import { readState } from "../src/daemon/state.ts";
import { ALERTS } from "../src/work/job-wish.ts";
import { projectId } from "../src/work/project.ts";
import { type DaemonProcess, startDaemon } from "./support/daemon-process.ts";
import { ASSISTANT, OWNER, OwnerPhone } from "./support/owner-phone.ts";

const HOUR = 3_600_000;
const LATE_MS = 2_000;
const WITHIN = { timeout: 60_000 };
let phone: OwnerPhone;
let daemon: DaemonProcess | undefined;

beforeEach(async () => {
  phone = await OwnerPhone.open();
  subscribeAlerts(phone.shop.at.home, OWNER, new Date(Date.now() + 30 * 24 * HOUR).toISOString());
  daemon = await startDaemon(
    {
      ...phone.shop.env,
      ...{ APP_GATEWAY_MODE: "mock", APP_WHATSAPP_MOCK_URL: phone.channel.url },
      ...{ APP_WHATSAPP_OWNER: OWNER, APP_WHATSAPP_ACCOUNT: ASSISTANT, LANG: "el_GR.UTF-8" },
    },
    ["--late-ms", String(LATE_MS), "--channel-first-ms", "200"],
  );
  await expect.poll(() => state()?.channels?.whatsapp?.running, WITHIN).toBe(true);
}, 120_000);
afterEach(() => daemon?.kill());

const state = () => readState(phone.shop.at.home);
const summaries = () =>
  phone.channel
    .arrived()
    .filter(({ text }) => text.includes("Παραλείφθηκαν"))
    .map(({ text }) => text);

/** The program does not look for so long, whatever it is doing. `meanwhile` is what the world does in that time. */
async function sleeps(meanwhile: () => Promise<number>): Promise<void> {
  daemon?.child.kill("SIGSTOP");
  // A sleep is a time in which nobody looks, so here a time has to pass.
  const until = Math.max(await meanwhile(), Date.now() + LATE_MS + 1_000);
  await new Promise((done) => setTimeout(done, until - Date.now()));
  daemon?.child.kill("SIGCONT");
}

it("reaches the channel, skips by the policy, and tells the person once what was skipped and what expired", async () => {
  const { system, owner } = phone.shop.at;
  const service = new CronService({ call: owner.call.bind(owner), clock: new SystemClock() });
  const job = await service.save(
    service.propose({
      ...{ name: "Χάπια", text: "κάθε ώρα", timezone: "Europe/Athens", delivery_channel: ALERTS },
      does: parseBlueprint({ format: "cron_blueprint/1", kind: "remind", text: "Πάρε τα χάπια" }),
      missed_run_policy: "skip",
    }),
  );
  const { root } = phone.shop;
  const { grant } = await submit(system, "run-asks", {
    ...{ mode: "ask", tool_classes: ["shell"] },
    project: { project_id: projectId(root), root, display_name: "Έργο" },
  });
  const { run_id, lease_epoch } = grant.run;
  const { approval } = await system.call("trust.approval_create", {
    ...{ run_id, lease_epoch, life_ms: 10_000 },
    request: {
      ...{ permission: "process_exec", tool_class: "shell" },
      command: { shell: "rm -r build" },
    },
  });
  // It has to look once while the question waits, or it cannot know of it.
  const asked = Date.now();
  await expect
    .poll(() => Date.parse(state()?.last_look_at ?? ""), WITHIN)
    .toBeGreaterThan(asked + 1_500);

  await sleeps(async () => {
    await owner.call("cron.resume", {
      job_id: job.job_id,
      next_run_utc: new Date(Math.floor(Date.now() / HOUR) * HOUR - 3 * HOUR).toISOString(),
    });
    return Date.parse(approval.expires_at_utc) + 500;
  });
  await expect.poll(() => state()?.woken?.is_done, WITHIN).toBe(true);
  expect(state()?.woken).toMatchObject({
    ...{ channel: "reached", is_sent: true, expired: [approval.summary] },
    skipped: [{ name: "Χάπια", missed: 4, combined: false }],
  });
  await expect.poll(summaries, WITHIN).toHaveLength(1);
  const [text] = summaries();
  expect(text).toContain("«Χάπια»: 4 φορές");
  expect(text).toContain(approval.summary);
  expect(text).toContain("έληξαν");
  const rows = await owner.call("cron.history", { job_id: job.job_id, limit: 10 });
  expect(rows.map(({ status }) => status)).toEqual(["skipped_missed"]);

  // The status says it too, also when nobody reads the channel.
  const said = await phone.shop.cli(["daemon", "status"]);
  expect(said.out).toContain("after the last sleep:");
  expect(said.out).toContain('"Χάπια": 4 times');

  // The next sleep misses nothing: it is written down, and nobody is told.
  const first = state()?.woken?.at;
  await sleeps(async () => 0);
  await expect.poll(() => state()?.woken?.at === first, WITHIN).toBe(false);
  await expect.poll(() => state()?.woken?.is_done, WITHIN).toBe(true);
  expect(state()?.woken).toMatchObject({ skipped: [], expired: [], is_sent: false });
  expect(summaries()).toHaveLength(1);
}, 180_000);
