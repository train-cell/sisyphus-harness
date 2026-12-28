/**
 * The switch of away mode on a paired phone (plan §13 "Away mode": from WhatsApp, tray, mobile or terminal). The kernel is real and holds the mode,
 * the phone speaks HTTPS with the home listener, and the battery is a file of the test.
 * stands in: `caffeinate`, by the script of the kernel's own tests, because a real one would change how this computer sleeps.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { batteryOf, homeWithBattery } from "../../cli/test/support/battery.ts";
import { kernelHome } from "../../runtime/test/support/kernel-run.ts";
import type { WebServer } from "../src/server.ts";
import type { PhoneAway, PhoneStatus } from "../src/wire.ts";
import { Phone, type TestCertificate, testCertificate, typeWords } from "./support/home.ts";
import { Lab } from "./support/lab.ts";
import { Browser, codeOf, dataOf } from "./support/web.ts";

const HOUR = 3_600_000;
let lab: Lab;
let certificate: TestCertificate;
let server: WebServer;
let studio: Browser;
let acting: Phone;
let reader: Phone;
let commands = 0;
const command = () => `cmd-phone-away-${++commands}`;

async function phoneOf(acts_for_owner: boolean): Promise<Phone> {
  const made = await studio.post("/devices/pair", { acts_for_owner });
  const { words } = dataOf<{ words: string }>(made);
  const paired = await typeWords(server, certificate, words);
  expect(paired.status, paired.text).toBe(201);
  return new Phone(server, certificate, paired);
}
const kernelSays = () => lab.at.owner.call("kernel.away_mode_status", {});
const press = (phone: Phone, enabled: unknown, command_id = command()) =>
  phone.ask("POST", "/mobile/away", { command_id, enabled });

beforeAll(async () => {
  lab = Lab.in((await homeWithBattery()).at);
  await batteryOf(lab.at, 80);
  certificate = testCertificate();
  const { cert, key } = certificate;
  server = await lab.serve({ home: { address: "127.0.0.1", port: 0, cert, key } });
  studio = await Browser.signIn(server);
  [acting, reader] = [await phoneOf(true), await phoneOf(false)];
}, 60_000);
beforeEach(async () => {
  await batteryOf(lab.at, 80);
  await lab.at.owner.call("kernel.away_mode_set", { until_utc: null });
});
afterAll(() => lab.close());

describe("away mode from a phone", () => {
  it("is on for ten hours and for the scheduled jobs, and off again, and the answer is what the kernel says", async () => {
    const before = Date.now();
    const on = dataOf<PhoneAway>(await press(acting, true));
    const said = await kernelSays();
    expect(on).toEqual({ is_on: true, until_utc: said.until_utc, refused: null });
    const until = Date.parse(said.until_utc ?? "");
    expect(until).toBeGreaterThanOrEqual(before + 10 * HOUR);
    expect(until).toBeLessThanOrEqual(Date.now() + 10 * HOUR);
    expect(said).toMatchObject({ may_run: ["cron"], max_tokens: null, max_cost_usd: null });
    // What away mode does not do here is for the page to say, as the chat says it: a computer that is not kept awake, and work that may not begin.
    expect((await reader.read<PhoneStatus>("/mobile/status")).away).toEqual({
      is_on: true,
      until_utc: said.until_utc,
      keeps_awake: true,
      may_run: ["cron"],
    });
    const off = dataOf<PhoneAway>(await press(acting, false));
    expect(off).toEqual({ is_on: false, until_utc: null, refused: null });
    expect((await kernelSays()).is_on).toBe(false);
  });

  it("leaves a mode that is on already as the person has chosen it at the computer", async () => {
    const until_utc = new Date(Date.now() + 30 * HOUR).toISOString();
    const mine = { until_utc, may_run: ["cron", "trials"] as const, max_cost_usd: 2 };
    await lab.at.owner.call("kernel.away_mode_set", { ...mine, may_run: [...mine.may_run] });
    const chosen = await kernelSays();
    expect(dataOf<PhoneAway>(await press(acting, true)).until_utc).toBe(chosen.until_utc);
    expect(await kernelSays()).toEqual(chosen);
  });

  it("leaves the choice of the computer also when both are pressed at the same moment", async () => {
    const lost: unknown[] = [];
    for (let round = 0; round < 40; round += 1) {
      await lab.at.owner.call("kernel.away_mode_set", { until_utc: null });
      const until_utc = new Date(Date.now() + 30 * HOUR).toISOString();
      const mine = { until_utc, reason: "at work", may_run: ["cron", "trials"], max_cost_usd: 2 };
      const presses = press(acting, true);
      // The phone needs a moment longer, so the computer comes a little later each time, and meets each of its steps.
      await new Promise((done) => setTimeout(done, round / 2));
      const [studioSaid, phoneSaid] = await Promise.all([
        studio.post("/away", { command_id: command(), enabled: true, ...mine }),
        presses,
      ]);
      expect([studioSaid.status, phoneSaid.status]).toEqual([200, 200]);
      const { max_cost_usd, may_run } = await kernelSays();
      if (max_cost_usd !== 2) lost.push({ round, max_cost_usd, may_run });
    }
    expect(lost).toEqual([]);
  });

  it("does it once for one press, also when the phone sends it again", async () => {
    const name = command();
    const first = dataOf<PhoneAway>(await press(acting, true, name));
    expect(dataOf<PhoneAway>(await press(acting, true, name))).toEqual(first);
    // The same name for another wish is no press of anybody.
    const other = await press(acting, false, name);
    expect([other.status, codeOf(other)]).toEqual([409, "ERR_COMMAND_CONFLICT"]);
    expect((await kernelSays()).is_on).toBe(true);
  });

  it.each([19, null])("does not begin with a battery of %s, and says so", async (percent) => {
    await batteryOf(lab.at, percent);
    const said = dataOf<PhoneAway>(await press(acting, true));
    expect(said).toEqual({ is_on: false, until_utc: null, refused: { battery_percent: percent } });
    expect((await kernelSays()).is_on).toBe(false);
  });

  it("takes nothing but on and off: no time, no limit, no other work and no reason", async () => {
    const wish = { command_id: command(), enabled: true };
    for (const more of [
      { until_utc: new Date(Date.now() + 200 * HOUR).toISOString() },
      { may_run: ["trials"] },
      { max_cost_usd: 500 },
      { reason: "x" },
    ])
      expect((await acting.ask("POST", "/mobile/away", { ...wish, ...more })).status).toBe(400);
    for (const wrong of ["true", 1, null, undefined])
      expect((await press(acting, wrong)).status, String(wrong)).toBe(400);
    expect((await kernelSays()).is_on).toBe(false);
  });

  it("is refused to a phone that only reads, also from the moment on in which the owner takes the right back", async () => {
    const refused = await press(reader, true);
    expect([refused.status, codeOf(refused)]).toEqual([403, "ERR_DENIED"]);
    const given = (acts_for_owner: boolean) =>
      lab.at.owner.call("trust.device_pair", { device_id: acting.id, acts_for_owner });
    await given(false);
    try {
      expect((await press(acting, true)).status).toBe(403);
    } finally {
      await given(true);
    }
    expect((await kernelSays()).is_on).toBe(false);
    // The row of the page of this computer, with its time and its limits, is still not there for a phone.
    const whole = { command_id: command(), enabled: false };
    expect((await acting.ask("POST", "/away", whole)).status).toBe(404);
  });
});

describe("the program that begins the jobs", () => {
  const programOf = async () => (await reader.read<PhoneStatus>("/mobile/status")).program;

  it("is said to the phone, because without it no job begins in away mode either", async () => {
    expect(await programOf()).toBe(false);
    const lock = { locks: [{ kind: "resource" as const, name: "daemon" }], owner: "the-program" };
    await lab.at.system.call("guards.acquire_lock", { ...lock, wait_ms: 0 });
    try {
      expect(await programOf()).toBe(true);
    } finally {
      await lab.at.system.call("guards.release_lock", lock);
    }
    expect(await programOf()).toBe(false);
  });
});

/** The last one of this file: its home closes every server that the file has opened. */
describe("a kernel that is gone", () => {
  it("is no off and no on: the press fails, the page hears that nobody knows, and the next kernel has the mode off", async () => {
    // The right of a phone to act has a mark of the kernel, and the next kernel knows it only by a key that was kept.
    const other = Lab.in(await kernelHome({ keepsSecrets: true }));
    try {
      const { cert, key } = certificate;
      const home = { address: "127.0.0.1", port: 0, cert, key };
      const its = await other.serve({ home });
      const made = await (await Browser.signIn(its)).post("/devices/pair", {
        acts_for_owner: true,
      });
      const { words } = dataOf<{ words: string }>(made);
      const phone = new Phone(its, certificate, await typeWords(its, certificate, words));
      const name = command();
      expect(dataOf<PhoneAway>(await press(phone, true)).is_on).toBe(true);
      await other.crash();
      const failed = await press(phone, false, name);
      expect([503, 504], failed.text).toContain(failed.status);
      await other.start();
      expect((await phone.read<PhoneStatus>("/mobile/status")).away?.is_on).toBe(false);
      // The same press once more is done now, and a new one begins the mode again.
      expect(dataOf<PhoneAway>(await press(phone, false, name)).is_on).toBe(false);
      expect(dataOf<PhoneAway>(await press(phone, true)).is_on).toBe(true);
    } finally {
      await other.close();
    }
  });
});
