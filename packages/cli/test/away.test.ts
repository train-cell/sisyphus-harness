/**
 * Away mode in the terminal (plan §13, §14): `away on`, `away off` and `away status` over the real kernel, which holds the mode. The battery is the one
 * that the kernel reads, here from files in the form of Linux. No test keeps this computer awake: a debug kernel takes a stand-in for the program
 * that does.
 * stands in: `caffeinate`, by the script of the kernel's own tests, because a real one would change how this computer sleeps.
 */
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type Call, ProcessWorker, Scheduler, SystemClock, Worktrees } from "@harness/cron";
import { KernelError } from "@harness/protocol";
import { afterAll, beforeAll, beforeEach, describe, expect, it, onTestFinished } from "vitest";
import { killKernel, removeHome } from "../../protocol/test/client/support/real-kernel.ts";
import { type KernelHome, submit } from "../../runtime/test/support/kernel-run.ts";
import { untilOf } from "../src/away/until.ts";
import { awayWordsOf } from "../src/away/words.ts";
import { batteryOf, homeWithBattery } from "./support/battery.ts";
import { cli } from "./support/terminal.ts";

const greek = { LANG: "el_GR.UTF-8" };
const [en, el] = [awayWordsOf("en"), awayWordsOf("el")];

let at: KernelHome;
let env: Record<string, string>;
const run = (words: string[], more: Record<string, string> = {}) =>
  cli(words, { env: { ...env, ...more } });
const kernelSays = () => at.owner.call("kernel.away_mode_status", {});

const battery = (percent: number | null) => batteryOf(at, percent);

beforeAll(async () => {
  ({ at, env } = await homeWithBattery());
});

beforeEach(async () => {
  await battery(80);
  await at.owner.call("kernel.away_mode_set", { until_utc: null });
});

afterAll(async () => {
  at.system.close();
  at.owner.close();
  await killKernel(at.kernel);
  await removeHome(at.home);
});

describe("away mode in the terminal", () => {
  it("is switched on and off through the kernel, and shows what the kernel says", async () => {
    const on = await run([
      "away",
      "on",
      "--until",
      "8h",
      "--reason",
      "στη δουλειά",
      "--max-cost",
      "2",
      "--json",
    ]);
    expect(on.exit).toBe(0);
    const said = await kernelSays();
    expect(on.json()).toMatchObject({ ...said, power: "battery", battery_percent: 80 });
    expect(said).toMatchObject({
      is_on: true,
      reason: "στη δουλειά",
      may_run: ["cron"],
      max_cost_usd: 2,
      max_tokens: null,
      keeps_awake: true,
    });
    const left = Date.parse(said.until_utc ?? "") - Date.now();
    expect(left).toBeGreaterThan(7.9 * 3_600_000);
    expect(left).toBeLessThanOrEqual(8 * 3_600_000);

    const status = await run(["away", "status"]);
    expect(status.exit).toBe(0);
    expect(status.out).toContain("away mode: on, until ");
    expect(status.out).toContain("reason: στη δουλειά");
    expect(status.out).toContain("is kept awake");
    expect(status.out).toContain("on battery, 80 %");
    const inGreek = await run(["away"], greek);
    expect(inGreek.out).toContain("λειτουργία απουσίας: ανοιχτή, έως ");
    expect(inGreek.out).toContain("με μπαταρία, 80 %");

    expect(await run(["away", "off"])).toMatchObject({ exit: 0, out: `${en.isOff}\n` });
    expect(await kernelSays()).toMatchObject({ is_on: false, ended: "person" });
    expect(await run(["away", "off"], greek)).toMatchObject({ exit: 0, out: `${el.wasOff}\n` });
    expect((await run(["away", "status"])).out).toContain(en.ended.person);
  });

  it("changes the mode that is on, and names other work only when it is asked to", async () => {
    await run(["away", "on", "--until", "1h", "--reason", "πρώτη"]);
    const more = await run(["away", "on", "--until", "2h", "--may-run", "all", "--json"]);
    expect(more.json()).toMatchObject({ is_on: true, may_run: ["cron", "trials"], reason: null });
    const none = await run(["away", "on", "--may-run", "nothing", "--json"]);
    expect(none.json()).toMatchObject({ is_on: true, may_run: [] });
    expect((await run(["away"])).out).toContain(`${en.mayRun}: ${en.nothing}`);
  });

  it("refuses words that it does not know, and changes nothing", async () => {
    for (const words of [
      ["--until", "tomorrow"],
      ["--until", "2026-12-31"],
      ["--until", "8d"],
      ["--until", "2020-01-01T09:00"],
      ["--may-run", "everything"],
      ["--max-cost", "-1"],
      ["--reason", "δύο\nγραμμές"],
    ]) {
      const said = await run(["away", "on", ...words, "--json"]);
      expect({ words, exit: said.exit }).toEqual({ words, exit: 2 });
    }
    expect((await kernelSays()).is_on).toBe(false);
  });

  it("says when no lasting program runs, because then nothing begins and the kernel may end", async () => {
    const said = await run(["away", "on", "--until", "1h"]);
    expect(said.err).toContain("daemon start");
    expect((await run(["away", "on", "--until", "1h", "--json"])).json()).toMatchObject({
      lasting_program: false,
    });
  });
});

describe("away mode and the battery", () => {
  it.each([21, 20])("begins at %i %", async (percent) => {
    await battery(percent);
    const said = await run(["away", "on", "--until", "1h", "--json"]);
    expect(said.exit).toBe(0);
    expect(said.json()).toMatchObject({ is_on: true, battery_percent: percent });
    await battery(20);
    expect((await kernelSays()).is_on).toBe(true);
  });

  it.each([
    [19, "on battery, 19 %"],
    [null, "unknown: the battery cannot be read"],
  ])("does not begin at %s, and says what the battery says", async (percent, words) => {
    await battery(percent);
    const said = await run(["away", "on", "--until", "1h"]);
    expect(said.exit).toBe(4);
    expect(said.err).toContain(words);
    const asJson = await run(["away", "on", "--until", "1h", "--json"]);
    expect(asJson.json()).toMatchObject({ error: { code: "ERR_AWAY_REFUSED" } });
    expect((await kernelSays()).is_on).toBe(false);
    const status = await run(["away", "status", "--json"]);
    expect(status.json()).toMatchObject({ is_on: false, battery_percent: percent });
  });

  it.each([19, null])("ends by itself at %s, and says why", async (percent) => {
    await run(["away", "on", "--until", "5h"]);
    await battery(percent);
    const status = await run(["away", "status", "--json"]);
    expect(status.json()).toMatchObject({ is_on: false, ended: "battery", keeps_awake: false });
    expect((await run(["away", "status"])).out).toContain(en.ended.battery);
    expect((await run(["away", "status"], greek)).out).toContain(el.ended.battery);
    // More charge does not bring it back.
    await battery(90);
    expect((await kernelSays()).is_on).toBe(false);
  });
});

describe("away mode gives no right to anything", () => {
  /** What a command of a run may do, what is left of the budget, and what a job in its quiet hours does. */
  async function rights(run_id: string, lease_epoch: number, job_id: string) {
    const { verdict, reason } = await at.system.call("trust.check_permission", {
      run_id,
      request: {
        permission: "process_exec",
        tool_class: "shell",
        command: { shell: "curl https://example.invalid" },
      },
    });
    const wish = { run_id, lease_epoch, attempt: 1, provider_id: "replay" };
    const reserved = await at.system
      .call("guards.reserve", { ...wish, tokens_high: 10 ** 9, cost_usd_high: 0 })
      .then(
        () => "reserved",
        (error: unknown) => (error instanceof KernelError ? error.code : String(error)),
      );
    const call: Call = at.system.call.bind(at.system);
    const scheduler = new Scheduler({
      call,
      clock: new SystemClock(),
      // A reminder needs no worker. This one would only end.
      worker: new ProcessWorker({ command: [process.execPath, "-e", ""], env: {} }),
      worktrees: new Worktrees(`${at.home}-jobs`),
      // stands in: the look for room, which a busy computer would answer in another way each time.
      room: async () => [],
    });
    const standing = await scheduler.tick();
    await scheduler.stop();
    const history = await at.system.call("cron.history", { job_id, limit: 10 });
    return { verdict, reason, reserved, standing, history };
  }

  it("the answers about a command, a budget and quiet hours are the same before, during and after it", async () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "away-project-")));
    onTestFinished(() => rmSync(root, { recursive: true, force: true }));
    const project = { project_id: "demo", root, display_name: "Δοκιμή" };
    const { grant } = await submit(at.system, "run-away", { project, caps: { max_tokens: 1_000 } });
    const { lease_epoch } = grant.run;
    const now = new Date();
    const hour = (shift: number) =>
      `${String((now.getUTCHours() + shift + 24) % 24).padStart(2, "0")}:00`;
    const stored = await at.system.call("store.put_blob", {
      project_id: "cron",
      retention_class: "evidence",
      data_hex: Buffer.from(
        '{"format":"cron_blueprint/1","kind":"remind","text":"ησυχία"}',
      ).toString("hex"),
    });
    const { job_id } = await at.owner.call("cron.register", {
      name: "σε ώρες ησυχίας",
      trigger: { kind: "once", at_utc: new Date(now.getTime() - 5_000).toISOString() },
      timezone: "UTC",
      blueprint_sha256: stored.sha256,
      quiet_hours: { start_local: hour(-1), end_local: hour(3) },
      missed_run_policy: "run_once",
      next_run_utc: new Date(now.getTime() - 5_000).toISOString(),
      permissions: [],
      origin_kind: "human",
      delivery_channel: null,
    });
    const before = await rights("run-away", lease_epoch, job_id);
    expect(before.reserved).toBe("ERR_BUDGET_EXHAUSTED");
    expect(before.history).toEqual([]);
    expect((await run(["away", "on", "--until", "1h", "--may-run", "all"])).exit).toBe(0);
    expect((await kernelSays()).is_on).toBe(true);
    expect(await rights("run-away", lease_epoch, job_id)).toEqual(before);
    await run(["away", "off"]);
    expect(await rights("run-away", lease_epoch, job_id)).toEqual(before);
    rmSync(`${at.home}-jobs`, { recursive: true, force: true });
  });
});

describe("the end that a person writes", () => {
  // A Saturday in summer time, at 16:45 on the clock of this computer.
  const now = new Date(2026, 6, 18, 16, 45, 10);
  const local = (day: number, hour: number, minute: number) =>
    new Date(2026, 6, day, hour, minute, 0).getTime();

  it("is a length, a time of the day that comes next, or a date with its time", () => {
    expect(untilOf("45m", now).getTime() - now.getTime()).toBe(45 * 60_000);
    expect(untilOf("3d", now).getTime() - now.getTime()).toBe(3 * 86_400_000);
    expect(untilOf(undefined, now).getTime() - now.getTime()).toBe(10 * 3_600_000);
    expect(untilOf("18:30", now).getTime()).toBe(local(18, 18, 30));
    expect(untilOf("7:05", now).getTime()).toBe(local(19, 7, 5));
    // The minute that goes on now has begun, so it is the one of tomorrow.
    expect(untilOf("16:45", now).getTime()).toBe(local(19, 16, 45));
    expect(untilOf("2026-07-20T09:00", now).getTime()).toBe(local(20, 9, 0));
    expect(untilOf("2026-07-20 09:00", now).getTime()).toBe(local(20, 9, 0));
    expect(untilOf("2026-07-20T09:00Z", now).toISOString()).toBe("2026-07-20T09:00:00.000Z");
  });

  it("is refused when it could mean two things", () => {
    for (const text of [
      "",
      "10",
      "24:00",
      "18",
      "tonight",
      "2026-07-20",
      "1h30m",
      "2026-13-40T09:00",
    ])
      expect(() => untilOf(text, now), text).toThrow(/--until takes a time like/);
  });
});
