/**
 * A day of the whole program with its gateway, its lasting program and its kernel, and not one packet leaves this computer (plan §18 G:M6#1, §13,
 * H14 P4). All of them stand behind a wall of the system that kills whoever tries (`killing-wall.ts`), so a try would show as a program that is
 * gone. The same end comes to whoever opens the memory of another assistant of this person. The first two tests show that the wall sees a real one.
 * stands in: the servers of WhatsApp, by the played transport and the fake channel; the replay server, for a real model; and the speech program,
 * because the real one needs a model that the owner downloads.
 */
import { spawnSync } from "node:child_process";
import { createHmac } from "node:crypto";
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { CronService, parseBlueprint, SystemClock, type Trigger } from "@harness/cron";
import { VOICE_FLAGS } from "@harness/gateways";
import { expect, it, onTestFinished, vi } from "vitest";
import { allowApprovals } from "../../../gateways/src/whatsapp/device.ts";
import { says, text } from "../../../runtime/test/support/replay.ts";
import { readState } from "../../src/daemon/state.ts";
import { ALERTS } from "../../src/work/job-wish.ts";
import { DaemonPhone } from "../support/daemon-phone.ts";
import { startGatewayProcess } from "../support/gateway-process.ts";
import { BEHIND_THE_WALL, wallAround, walled } from "../support/killing-wall.ts";
import { OWNER_ID } from "../support/owner-chat.ts";
import { needsYes } from "../support/workshop.ts";

vi.setConfig({ testTimeout: 300_000 });
const WAIT = { timeout: 90_000 };
const SPEECH_STAND_IN = resolve(
  import.meta.dirname,
  "../../../gateways/test/support/speech-stand-in.mjs",
);

/** Runs a few lines of Node behind the wall: 0 when they came to their end, or the signal that ended them. */
function behindTheWall(lines: string, wall = BEHIND_THE_WALL): number | NodeJS.Signals | null {
  const [start = "", ...words] = [...wall, process.execPath, "-e", lines];
  // Without the guard of these tests, which the programs of a test get with its environment: it would stop the try before the wall sees it.
  const env = { PATH: process.env.PATH ?? "" };
  const { status, signal } = spawnSync(start, words, { env, timeout: 60_000, stdio: "ignore" });
  return signal ?? status;
}

it("the wall sees whoever tries to leave: a connection, a packet and the question for a name end the program", () => {
  // The address is one that nobody has (RFC 5737), and the name ends as no name does (RFC 2606). Nothing of this reaches anybody.
  const tcp = `require("node:net").connect(9, "192.0.2.1").on("error", () => {})`;
  const udp = `require("node:dgram").createSocket("udp4").send("x", 9, "192.0.2.1", () => {})`;
  const name = `require("node:dns").lookup("example.invalid", () => {})`;
  const child = `require("node:child_process").execFileSync(process.execPath, ["-e", ${JSON.stringify(tcp)}])`;
  for (const lines of [tcp, udp, name]) expect(behindTheWall(lines), lines).toBe("SIGKILL");
  // A program that somebody behind the wall has started is behind it too.
  expect(behindTheWall(child)).toBe(1);
  const here = `require("node:net").createServer().listen(0, "127.0.0.1", function () { this.close(); })`;
  expect(behindTheWall(here)).toBe(0);
});

it("the wall sees whoever opens the memory of another assistant or asks at the port of a gateway that runs already", () => {
  // stands in: the folder of another assistant. The real ones stand in the same rule and are opened by nobody here.
  const folder = realpathSync(mkdtempSync(join(tmpdir(), "of-another-")));
  onTestFinished(() => rmSync(folder, { recursive: true }));
  writeFileSync(join(folder, "memory.md"), "x");
  const reads = `require("node:fs").readFileSync(${JSON.stringify(join(folder, "memory.md"))})`;
  const lists = `require("node:fs").readdirSync(${JSON.stringify(folder)})`;
  const writes = `require("node:fs").writeFileSync(${JSON.stringify(join(folder, "new"))}, "")`;
  for (const lines of [reads, lists, writes]) {
    expect(behindTheWall(lines), lines).toBe(0);
    expect(behindTheWall(lines, wallAround([folder])), lines).toBe("SIGKILL");
  }
  const asks = `require("node:net").connect(7421, "127.0.0.1").on("error", () => {})`;
  expect(behindTheWall(asks)).toBe("SIGKILL");
});

let phone: DaemonPhone;
const turnsOn = async (flag: string, value = "on") =>
  expect((await phone.shop.cli(["flags", "set", flag, value])).exit, flag).toBe(0);

/** A reminder that comes to the phone when it is due. */
async function reminder(name: string, trigger: Trigger): Promise<string> {
  const { owner } = phone.shop.at;
  const service = new CronService({ call: owner.call.bind(owner), clock: new SystemClock() });
  const does = parseBlueprint({ format: "cron_blueprint/1", kind: "remind", text: name });
  const wish = { name, trigger, timezone: "Europe/Athens", does, delivery_channel: ALERTS };
  return (await service.save(service.propose(wish))).job_id;
}

it("a message, its question, a voice note, a webhook, the local API and a job by the clock: no program tries to leave", async () => {
  phone = await DaemonPhone.open({
    keepsSecrets: true,
    starts: (kernel, beside) => walled(kernel, join(beside, "walled-kernel")),
  });
  const { shop, channel } = phone;
  const { owner, system, home } = shop.at;
  await shop.modelSays([
    needsYes(),
    says(text("Η ημερομηνία είναι έτοιμη.")),
    says(text("Είναι μεσημέρι.")),
    says(text("Γεια από τον υπολογιστή.")),
  ]);
  for (const flag of ["gateway.api", "gateway.webhooks", VOICE_FLAGS.hear.flag_id])
    await turnsOn(flag);
  await allowApprovals(owner, system, home);
  const token = (await shop.cli(["gateway", "token", "Επεξεργαστής"])).out.trim();
  const hook = ["gateway", "hook", "calendar", "--event", "calendar_changed", "--new-secret"];
  const secret = (await shop.cli(hook)).out.trim();
  await reminder("Άλλαξε το πρόγραμμα", { kind: "event", event: "calendar_changed" });

  channel.media("note-1", new Uint8Array([1, 2, 3]));
  const speech = {
    command: [process.execPath, SPEECH_STAND_IN],
    env: { STAND_IN_MODE: "hear", STAND_IN_TEXT: "Τι ώρα είναι;", STAND_IN_LANGUAGE: "el" },
  };
  const env = { ...phone.place, APP_VOICE_PROGRAM: JSON.stringify(speech) };
  const gateway = await startGatewayProcess(shop, env, undefined, BEHIND_THE_WALL);
  const { api, webhooks } = gateway.first as { api: string; webhooks: string };

  // A message in, its question on the phone, the yes from there, and the answer out.
  const task = phone.message("Πες μου την ημερομηνία");
  channel.push(task);
  await expect.poll(() => phone.came("approve SIS-1 "), WAIT).toHaveLength(1);
  const code = /approve SIS-1 ([A-Z0-9-]{9})`/u.exec(phone.came("approve SIS-1 ")[0] ?? "")?.[1];
  await phone.asks(`approve SIS-1 ${code}`);
  await expect.poll(() => phone.came("Η ημερομηνία είναι έτοιμη."), WAIT).toHaveLength(1);

  // A voice note: what was heard comes back, and then the answer to it.
  const note = phone.message("", { kind: "voice", media_ref: "note-1", sender_id: OWNER_ID });
  channel.push(note);
  await expect.poll(() => phone.came("Τι ώρα είναι;"), WAIT).toHaveLength(1);
  await expect.poll(() => phone.came("Είναι μεσημέρι."), WAIT).toHaveLength(1);

  // Another program of this computer.
  const response = await fetch(`${api}/chat/completions`, {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: JSON.stringify({ model: "auto", messages: [{ role: "user", content: "Γεια" }] }),
  });
  expect(await response.text()).toContain("Γεια από τον υπολογιστή.");

  // A signed event of another program makes its job due.
  const body = JSON.stringify({ text: "Άλλαξε" });
  const [id, at] = ["evt-1", String(Math.floor(Date.now() / 1000))];
  const key = Buffer.from(secret.slice("whsec_".length), "base64");
  const mac = createHmac("sha256", key).update(`${id}.${at}.${body}`).digest("base64");
  const signed = { "webhook-id": id, "webhook-timestamp": at, "webhook-signature": `v1,${mac}` };
  const headers = { "content-type": "application/json", ...signed };
  expect((await fetch(`${webhooks}calendar`, { method: "POST", headers, body })).status).toBe(200);
  const isDue = async () =>
    (await system.call("cron.list", {})).items.some((job) => job.next_run_utc !== null);
  await expect.poll(isDue, WAIT).toBe(true);
  // Nobody has ended it: it closes by itself when it is asked to.
  expect(await gateway.stop()).toBe(0);

  // The lasting program does the job of the event and one by the clock, and its own gateway brings both.
  for (const flag of ["gateway.api", "gateway.webhooks"]) await turnsOn(flag, "off");
  const job_id = await reminder("Πάρε τα χάπια", {
    kind: "cron_expression",
    expression: "0 5 * * *",
  });
  await owner.call("cron.resume", {
    job_id,
    next_run_utc: new Date(Date.now() + 1_000).toISOString(),
  });
  const daemon = await phone.startBehind(BEHIND_THE_WALL);
  onTestFinished(() => phone.ends(daemon));
  await expect.poll(() => phone.came("Άλλαξε το πρόγραμμα"), WAIT).toHaveLength(1);
  await expect.poll(() => phone.came("Πάρε τα χάπια"), WAIT).toHaveLength(1);

  // Whoever had tried would be gone: the channel would have been begun again, and the others would have ended.
  const state = readState(home);
  expect(state?.channels?.whatsapp).toMatchObject({ running: true, attempts: 1, last_end: null });
  expect([daemon.child.exitCode, daemon.child.signalCode]).toEqual([null, null]);
  const { child: kernel } = shop.at.kernel;
  expect([kernel.exitCode, kernel.signalCode]).toEqual([null, null]);
  const { runs } = await system.call("run.list", { limit: 10 });
  expect(runs.map((run) => run.state)).toEqual(["succeeded", "succeeded", "succeeded"]);
});
