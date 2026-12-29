/**
 * `daemon status` says for each part of the lasting program whether it is on, when it last ended and what comes next (plan §13, point 5):
 * the jobs, the WhatsApp channel, and the nightly work. It says so in English and in Greek, and as JSON. Real kernel, real program: the channel
 * is the real `gateway` program in mock mode, which ends at once. Jobs that ran and questions that wait stand in `daemon-view.test.ts`.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { kernelBinary, killKernel } from "../../protocol/test/client/support/real-kernel.ts";
import { type KernelHome, kernelHome } from "../../runtime/test/support/kernel-run.ts";
import { programEnded, removeOwnHome } from "./support/daemon-home.ts";
import { cli } from "./support/terminal.ts";

let at: KernelHome;
let env: Record<string, string>;
const greek = { LANG: "el_GR.UTF-8" };
const run = (words: string[], more: { env?: Record<string, string> } = {}) =>
  cli(words, { env: { ...env, ...more.env } });
const both = (said: { out: string; err: string }) => `${said.out}${said.err}`;

type Status = {
  running: boolean;
  scheduler: { on: boolean; jobs: number; last: object | null; next: object | null };
  channels: {
    name: string;
    on: boolean;
    paired: boolean | null;
    running: boolean;
    pid: number | null;
    last_end: string | null;
    next: string | null;
  }[];
  nightly: { on: boolean; last_end: string | null; next: string | null };
};
const statusOf = async (): Promise<Status> =>
  (await run(["daemon", "status", "--json"])).json() as Status;

async function until(
  condition: () => Promise<boolean>,
  what: string,
  withinMs = 30_000,
): Promise<void> {
  for (const deadline = Date.now() + withinMs; !(await condition()); ) {
    if (Date.now() > deadline) throw new Error(`still not: ${what}`);
    await new Promise((done) => setTimeout(done, 100));
  }
}

beforeAll(async () => {
  at = await kernelHome();
  env = { APP_HOME: at.home, HARNESS_KERNEL_BIN: kernelBinary(), APP_GATEWAY_MODE: "mock" };
});

afterAll(async () => {
  await run(["flags", "set", "gateway.whatsapp", "off"]);
  await run(["daemon", "stop"]);
  await programEnded(at.home);
  at.system.close();
  at.owner.close();
  await killKernel(at.kernel);
  removeOwnHome(at.home);
});

describe("the status of each part of the lasting program", () => {
  it("says that the jobs, the WhatsApp channel and the nightly work are off when nothing is switched on", async () => {
    const status = await statusOf();
    expect(status.scheduler).toMatchObject({ on: false, jobs: 0, last: null, next: null });
    expect(status.channels).toEqual([
      expect.objectContaining({
        name: "whatsapp",
        on: false,
        paired: null,
        running: false,
        pid: null,
      }),
    ]);
    expect(status.nightly).toMatchObject({ on: false, last_end: null, next: null });
  });

  it("says each part in the words of the person, in English and in Greek", async () => {
    const english = both(await run(["daemon", "status"]));
    expect(english).toContain("jobs: none");
    expect(english).toContain("WhatsApp: off");
    expect(english).toContain("nightly work: off");
    const inGreek = both(await run(["daemon", "status"], { env: greek }));
    expect(inGreek).toContain("δουλειές: καμία");
    expect(inGreek).toContain("WhatsApp: κλειστό");
    expect(inGreek).toContain("νυχτερινή δουλειά: κλειστή");
  });

  it("says for the WhatsApp channel when it last ended and what comes next, while the program keeps it on", async () => {
    expect((await run(["flags", "set", "gateway.whatsapp", "on"])).exit).toBe(0);
    expect((await run(["daemon", "start", "--json"])).exit).toBe(0);
    await until(
      async () =>
        (await statusOf()).channels[0]?.last_end !== null &&
        (await statusOf()).channels[0]?.next !== null,
      "the channel has ended once and has its next start",
    );
    const status = await statusOf();
    expect(status.running).toBe(true);
    expect(status.channels[0]).toMatchObject({
      name: "whatsapp",
      on: true,
      last_end: expect.any(String),
      next: expect.any(String),
    });
    // On and kept, and still of no use to anybody: no phone is paired, and the next line says it with the way to do it.
    expect(status.channels[0]?.paired).toBe(false);
    const english = both(await run(["daemon", "status"]));
    const way = /WhatsApp: on.*\n {2}no phone is paired.*: \S+ (gateway whatsapp \w+)\n/.exec(
      english,
    );
    // The command that it names is one that there is.
    const tried = await run((way?.[1] ?? "nothing").split(" "));
    expect(tried.exit, tried.screen).toBe(0);
    expect(both(await run(["daemon", "status"], { env: greek }))).toMatch(
      new RegExp(`WhatsApp: ανοιχτό.*\\n {2}δεν έχει συνδεθεί τηλέφωνο.*${way?.[1]}\\n`),
    );
    // stands in: what the messenger's own library writes once a phone has scanned the picture.
    const session = join(at.home, "gateways", "whatsapp", "session");
    mkdirSync(session, { recursive: true, mode: 0o700 });
    writeFileSync(join(session, "creds.json"), '{"account":{"details":"x"}}', { mode: 0o600 });
    expect((await statusOf()).channels[0]?.paired).toBe(true);
    expect(both(await run(["daemon", "status"]))).not.toContain("no phone is paired");
    expect((await run(["flags", "set", "gateway.whatsapp", "off"])).exit).toBe(0);
    expect((await run(["daemon", "stop"])).exit).toBe(0);
  });
});
