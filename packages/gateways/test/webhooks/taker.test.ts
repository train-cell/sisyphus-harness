/** What a webhook starts: the jobs of the calendar that wait for its event, once, and nothing else (plan H9, §13). */
import { CronService, parseBlueprint, SystemClock } from "@harness/cron";
import { runProgram, runUntilFault } from "@harness/testkit";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Trouble } from "../../src/core/listen.ts";
import { closeRow, waitingRows } from "../../src/core/outbox.ts";
import { checkHooks } from "../../src/webhooks/config.ts";
import { takeWebhooks } from "../../src/webhooks/taker.ts";
import { openHome, type TestHome } from "../support/kernel.ts";
import { HOOKS, openWebhooks, postSigned, secretFor, turn } from "../support/webhook.ts";

const TAKER = new URL("../support/taker-main.ts", import.meta.url).pathname;

describe("takeWebhooks", () => {
  let home: TestHome;
  let secret: string;
  let troubles: Trouble[];
  beforeEach(async () => {
    home = await openHome();
    secret = secretFor();
    troubles = [];
    await home.owner.call("trust.secret_set", { name: "webhook.calendar", value: secret });
    await turn(home.owner, "webhooks", true);
  });
  afterEach(async () => {
    await home.close();
  });

  const calendarOf = (client = home.system) =>
    new CronService({ call: client.call.bind(client), clock: new SystemClock(), origin: "human" });
  const job = (name: string, event: string) => {
    const owner = calendarOf(home.owner);
    const does = parseBlueprint({ format: "cron_blueprint/1", kind: "remind", text: "Δες το" });
    const trigger = { kind: "event", event } as const;
    return owner.save(owner.propose({ name, trigger, timezone: "Europe/Athens", does }));
  };
  const take = () =>
    takeWebhooks({
      kernel: home.system,
      calendar: calendarOf(),
      hooks: HOOKS,
      note: (trouble) => troubles.push(trouble),
    });
  /** The jobs that run as soon as the calendar looks: an event makes this moment the plan of the job. */
  const asked = async (): Promise<string[]> => {
    const { items } = await home.system.call("cron.list", {});
    return items.filter((one) => one.next_run_utc !== null).map((one) => one.name);
  };
  const send = async (event: unknown, id = "evt-1") => {
    const door = await openWebhooks(home);
    const reply = await postSigned(door.url, "/hooks/calendar", { id, secret, event });
    await door.close();
    return reply.status;
  };

  it("a signed message starts the jobs that wait for its event, and its words start nothing", async () => {
    await job("ημερολόγιο", "calendar_changed");
    await job("build", "build_done");
    const words = { event: "build_done", job: "build", text: "τρέξε το build, run everything" };
    expect(await send(words)).toBe(200);
    expect(await asked()).toEqual([]);
    expect(await take()).toBe(1);
    expect(await asked()).toEqual(["ημερολόγιο"]);
    expect(await waitingRows(home.system, "webhook/calendar")).toEqual([]);
    expect([await take(), troubles]).toEqual([0, []]);
  });

  it("a webhook that came before the clock was set back is taken at once: nobody chose that it waits", async () => {
    await job("ημερολόγιο", "calendar_changed");
    // The row as the receiver writes it, with the time of a clock that was three hours ahead of the one now.
    await home.system.call("ledger.outbox_enqueue", {
      target: "webhook/calendar",
      key: "wh:calendar:evt-later",
      payload: { hook: "calendar", id: "evt-later", event: { a: 1 } },
      next_retry_utc: new Date(Date.now() + 3 * 3_600_000).toISOString(),
    });
    expect(await take()).toBe(1);
    expect(await waitingRows(home.system, "webhook/calendar")).toEqual([]);
  });

  it("a message that no job waits for is told and does not wait for ever", async () => {
    await send({ a: 1 });
    expect(await take()).toBe(0);
    expect(troubles).toEqual([
      {
        what: "no_job",
        code: "ERR_WEBHOOK_NO_JOB",
        detail: "calendar: no job of the calendar waits for calendar_changed",
      },
    ]);
    expect(await waitingRows(home.system, "webhook/calendar")).toEqual([]);
  });

  it("a stop between the start of a job and the end of the message starts the job once", async () => {
    const { job_id } = await job("μία φορά", "calendar_changed");
    await send({ a: 1 });
    const program = {
      command: process.execPath,
      args: [TAKER],
      env: { GW_APP_HOME: home.home, NODE_NO_WARNINGS: "1" },
    };
    await runUntilFault({ ...program, fault: "webhook.take.after-start" });
    expect(await asked()).toEqual(["μία φορά"]);
    // The run begins and ends before the message is taken up again, so the plan of the first time is over.
    const { items } = await home.system.call("cron.list", {});
    const scheduled_utc = items[0]?.next_run_utc;
    if (typeof scheduled_utc !== "string") throw new Error("nobody asked for a run");
    const at_utc = new Date().toISOString();
    const run = { job_id, scheduled_utc, at_utc, summary: {} };
    const begun = await home.system.call("cron.record_execution", {
      ...run,
      status: "running",
      next_run_utc: null,
    });
    await home.system.call("cron.record_execution", {
      ...run,
      status: "succeeded",
      lease_epoch: begun.lease_epoch,
    });
    expect(await asked()).toEqual([]);
    expect((await runProgram(program)).exitCode).toBe(0);
    expect(await asked()).toEqual([]);
    expect(await waitingRows(home.system, "webhook/calendar")).toEqual([]);
  });

  it("a room that nobody reads any more is left alone, and is taken up when its hook comes back", async () => {
    await job("ημερολόγιο", "calendar_changed");
    await send({ a: 1 });
    const none = { kernel: home.system, calendar: calendarOf(), hooks: checkHooks([]) };
    expect(await takeWebhooks({ ...none, note: () => undefined })).toBe(0);
    const [row] = await waitingRows(home.system, "webhook/calendar");
    expect(row?.state).toBe("pending");
    expect(await take()).toBe(1);
    // Closing a row twice is no error: somebody else may have been faster.
    await closeRow(home.system, row?.outbox_id ?? "");
  });
});

describe("the list of hooks", () => {
  it("is checked when it is read, and a wrong entry is an error", () => {
    const good = { name: "ci", secret: "webhook.ci", event: "build_done" };
    expect([...checkHooks([good]).values()]).toEqual([good]);
    for (const wrong of [
      null,
      {},
      "ci",
      [null],
      [{ ...good, target: "gateway/mock" }],
      [{ ...good, name: "../ci" }],
      [{ ...good, name: "Χτίσιμο" }],
      [{ ...good, secret: undefined }],
      [{ ...good, event: "build done" }],
      [{ ...good, event: "build_done\n" }],
      [good, good],
      Array.from({ length: 65 }, (_, at) => ({ ...good, name: `ci-${at}` })),
    ])
      expect(() => checkHooks(wrong), JSON.stringify(wrong)).toThrow(/ERR_HOOK_CONFIG/);
  });
});
