/**
 * What a person has asked for in the chat comes by itself (plan §13 functions 3, 4 and 5; M6.4 R3, R4, R5): the lasting program runs, and nobody
 * starts a calendar, a job or a pass by hand. The program, its `gateway`, the kernel, the workers and the engine are the real ones, each in a
 * process of its own, and a kill is a real SIGKILL.
 * stands in: the servers of WhatsApp, by the played transport and the fake channel, because no test may reach the real ones.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { REPLY_PREFIX } from "@harness/gateways";
import { afterEach, describe, expect, it } from "vitest";
import { ALERT_TARGET } from "../../gateways/src/whatsapp/alerts.ts";
import { say } from "../../gateways/src/whatsapp/words.ts";
import { says, text } from "../../runtime/test/support/replay.ts";
import { PROPOSE } from "../src/work/flags.ts";
import { SETTING, settingOf } from "./support/changes.ts";
import { DaemonPhone } from "./support/daemon-phone.ts";
import { type DaemonProcess, isGone, programsOf } from "./support/daemon-process.ts";
import { OwnerPhone } from "./support/owner-phone.ts";

const WITHIN = { timeout: 60_000 };
/** A minute that the owner has named has to come, and it is a real one. */
const ITS_MINUTE = { timeout: 180_000 };
const MINUTE = 60_000;

let phone: DaemonPhone;
let daemon: DaemonProcess | undefined;
afterEach(async () => {
  if (daemon !== undefined) await phone.ends(daemon);
  daemon = undefined;
});

const call = () => phone.shop.at.owner;
/** The messages that are this text and nothing else: what was offered and kept has the same words in it. */
const came = (words: string): number =>
  phone.came(words).filter((said) => said === `${REPLY_PREFIX}${words}`).length;
const jobs = async () => (await call().call("cron.list", { limit: 10 })).items;
const statuses = async (job_id: string): Promise<string[]> =>
  (await call().call("cron.history", { job_id, limit: 10 })).map(({ status }) => status);

/** The owner asks for a reminder in the chat and says yes to it. Gives the ID of its job. */
async function keeps(what: string, when: string): Promise<string> {
  expect(await phone.asks(`θύμισέ μου ${when} ${what}`)).toContain("Απάντησε ναι");
  expect(await phone.asks("ναι")).toContain("Κρατήθηκε");
  const job = (await jobs()).find(({ name }) => name === what);
  if (job === undefined) throw new Error(`the yes has kept no job: ${daemon?.log()}`);
  return job.job_id;
}

/** The moment of a job is a second from now: a clock that the test moves, for one job. */
const isSoon = (job_id: string) =>
  call().call("cron.resume", {
    ...{ job_id, next_run_utc: new Date(Date.now() + 1_000).toISOString() },
  });

/** Nothing is on its way to the phone any more, so what has come by now is all that comes. */
async function allIsOut(): Promise<void> {
  const { system } = phone.shop.at;
  for (const target of [ALERT_TARGET, "gateway/whatsapp"])
    await expect
      .poll(() => system.call("ledger.outbox_pending", { target, limit: 10 }), WITHIN)
      .toEqual([]);
}

describe("what the owner has asked for in the chat", () => {
  it("a reminder and the daily briefing come at their minute, each once", async () => {
    phone = await DaemonPhone.open();
    daemon = await phone.start();
    const pills = await keeps("να πάρω τα χάπια", "σε 1 λεπτό");
    // Far enough for the question and the yes, also on a busy computer.
    const at = new Date(Math.ceil((Date.now() + 45_000) / MINUTE) * MINUTE);
    const time = at.toISOString().slice(11, 16);
    expect(await phone.asks(`/ενημέρωση ${time}`)).toContain(time);
    expect(await phone.asks("ναι")).toContain(say("briefing_kept", "el", { time }));
    const briefing = (await jobs()).find(({ job_id }) => job_id !== pills)?.job_id ?? "";
    expect(came("να πάρω τα χάπια")).toBe(0);
    const head = say("briefing_head", "el");
    expect(phone.came(head)).toEqual([]);

    await expect.poll(() => phone.came(head).length, ITS_MINUTE).toBe(1);
    expect(Date.now()).toBeGreaterThanOrEqual(at.getTime());
    await expect.poll(() => came("να πάρω τα χάπια"), ITS_MINUTE).toBe(1);
    await allIsOut();
    expect(came("να πάρω τα χάπια")).toBe(1);
    expect(phone.came(head)).toHaveLength(1);
    expect(await statuses(pills)).toEqual(["succeeded"]);
    expect(await statuses(briefing)).toEqual(["succeeded"]);
    // It was asked for once, so it is over.
    const none = say("reminder_list_none", "el");
    expect(await phone.asks("δείξε τις υπενθυμίσεις μου")).toContain(none);
  }, 400_000);

  it.each([
    { what: "before the calendar looks", holds: "program" },
    {
      what: "before the channel has it",
      holds: "channel",
    },
  ] as const)(
    "a kill of everything between the minute and the message, $what: the reminder comes once",
    async ({ holds }) => {
      phone = await DaemonPhone.open();
      daemon = await phone.start();
      // The owner names an hour of the night, so no quiet hours hold this one back, whenever the test runs.
      const job_id = await keeps("να κλείσω το φούρνο", "αύριο στις 23:30");
      const [channel = 0] = programsOf(daemon, "bin.ts gateway");
      expect(channel).toBeGreaterThan(0);
      // Whoever would do the next step stands still when the minute comes.
      if (holds === "program") daemon.child.kill("SIGSTOP");
      else process.kill(channel, "SIGSTOP");
      await isSoon(job_id);
      if (holds === "program") {
        await new Promise((done) => setTimeout(done, 1_500));
        expect(await statuses(job_id)).toEqual([]);
      } else {
        await expect.poll(() => statuses(job_id), WITHIN).toEqual(["succeeded"]);
      }
      expect(came("να κλείσω το φούρνο")).toBe(0);
      process.kill(channel, "SIGKILL");
      await daemon.kill();
      await isGone(channel);
      expect(came("να κλείσω το φούρνο")).toBe(0);

      daemon = await phone.start();
      await expect.poll(() => came("να κλείσω το φούρνο"), WITHIN).toBe(1);
      await allIsOut();
      expect(came("να κλείσω το φούρνο")).toBe(1);
      expect(await statuses(job_id)).toEqual(["succeeded"]);
    },
    240_000,
  );

  it("a job that fails at its minute is told, with its reason", async () => {
    phone = await DaemonPhone.open();
    const { shop } = phone;
    await shop.scene([says(text("δεν θα ειπωθεί"))]);
    const words = [
      "cron",
      "task",
      "every day at 5",
      "Πες κάτι",
      "--name",
      "Νέα",
      "--yes",
      "--json",
    ];
    const made = await shop.cli([...words, "--channel", ALERT_TARGET]);
    const { job_id } = made.json() as { job_id: string };
    // Its model is not in the settings any more when its minute comes.
    const { providers } = JSON.parse(
      readFileSync(join(shop.at.home, "config", "models.json"), "utf8"),
    );
    const [provider] = providers;
    const models = [{ ...provider.models[0], id: "another-model" }];
    shop.models({ default: "replay/another-model", providers: [{ ...provider, models }] });
    daemon = await phone.start();
    await isSoon(job_id);
    await expect.poll(() => phone.came("Νέα").length, WITHIN).toBe(1);
    expect(phone.came("Νέα")[0]).toContain("το μοντέλο της δεν υπάρχει στις ρυθμίσεις");
    await allIsOut();
    expect(phone.came("Νέα")).toHaveLength(1);
    expect(await statuses(job_id)).toEqual(["failed"]);
  }, 240_000);
});

describe("a yes to a change of the harness, from the phone", () => {
  it("the night starts the next pass by itself when the work of the person has ended", async () => {
    const owner = await OwnerPhone.open();
    await owner.pairs();
    const { system, owner: person } = owner.shop.at;
    await owner.waits("cand-one", SETTING, settingOf(0.6, 900));
    // The engine tries a change where the owner has worked, so there is one conversation.
    await owner.changes.conversation();
    await person.call("flags.set", {
      ...{ flag_id: PROPOSE, model_id: "*", proven_benefit: false },
      value: { kind: "switch", value: true },
      default_value: { kind: "switch", value: false },
    });
    // The run in which the change was proposed is still open: somebody works, and the night waits.
    const atWork = async () => (await system.call("run.list", { open: true, limit: 100 })).runs;
    expect(await atWork()).not.toEqual([]);
    await owner.lasting();
    const card = await owner.card();
    expect(await owner.saysYes(card)).toContain(say("change_approved", "en", { id: card.id }));
    expect(await owner.status("cand-one")).toBe("approved");
    for (const { run_id } of await atWork())
      await system.call("run.cancel", { run_id, reason: "the work is over" });
    await expect.poll(() => owner.status("cand-one"), { timeout: 120_000 }).toBe("shadow");
  }, 300_000);
});
