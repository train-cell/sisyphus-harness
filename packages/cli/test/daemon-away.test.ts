/**
 * Away mode and the lasting program (plan §14, R3): the kernel ends the mode when the battery is low, and the person, who is away, hears of it once. An
 * end by the person or by its time is no news. The kernel and the program are the real ones, and the battery is a file of the test.
 * stands in: `caffeinate`, by the script of the kernel's own tests, because a real one would change how this computer sleeps.
 */

import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, expect, it } from "vitest";
import { killKernel, removeHome } from "../../protocol/test/client/support/real-kernel.ts";
import type { KernelHome } from "../../runtime/test/support/kernel-run.ts";
import { awayWordsOf } from "../src/away/words.ts";
import { readState } from "../src/daemon/state.ts";
import { WHATSAPP } from "../src/work/flags.ts";
import { batteryOf, homeWithBattery } from "./support/battery.ts";
import { type DaemonProcess, endWithChannels, startDaemon } from "./support/daemon-process.ts";
import { cli } from "./support/terminal.ts";

const WITHIN = { timeout: 60_000 };
let at: KernelHome;
let env: Record<string, string>;
let daemon: DaemonProcess | undefined;

beforeEach(async () => {
  ({ at, env } = await homeWithBattery());
  await batteryOf(at, 80);
  await at.owner.call("flags.set", {
    flag_id: WHATSAPP.flag_id,
    model_id: "*",
    value: { kind: "switch", value: true },
    default_value: { kind: "switch", value: false },
    proven_benefit: false,
  });
});
afterEach(async () => {
  if (daemon !== undefined) await endWithChannels(daemon);
  at.system.close();
  at.owner.close();
  await killKernel(at.kernel);
  await removeHome(at.home);
});

/** The messages of the program to the person that wait for the channel. */
function told(): string[] {
  const ledger = new DatabaseSync(join(at.home, "state", "ledger.sqlite"), { readOnly: true });
  try {
    return ledger
      .prepare("SELECT payload_json FROM durable_outbox WHERE idempotency_key LIKE 'away_ended-%'")
      .all()
      .map((row) => String((JSON.parse(String(row.payload_json)) as { text?: unknown }).text));
  } finally {
    ledger.close();
  }
}
const isAwayKnown = () => typeof readState(at.home)?.away_since === "string";
const on = () => cli(["away", "on", "--until", "5h"], { env });

it("the person hears once that the battery has ended it, also from a program that has started again", async () => {
  daemon = await startDaemon(env);
  expect(await on()).toMatchObject({ exit: 0 });
  // An end by the person is no news.
  await expect.poll(isAwayKnown, WITHIN).toBe(true);
  expect(await cli(["away", "off"], { env })).toMatchObject({ exit: 0 });
  await expect.poll(isAwayKnown, WITHIN).toBe(false);
  expect(told()).toEqual([]);

  expect(await on()).toMatchObject({ exit: 0 });
  await expect.poll(isAwayKnown, WITHIN).toBe(true);
  await batteryOf(at, 19);
  await expect.poll(told, WITHIN).toHaveLength(1);
  const words = awayWordsOf("en");
  expect(told()).toEqual([
    words.endedByBattery(words.battery({ power: "battery", battery_percent: 19 })),
  ]);

  // It ends while no program runs: the next one has read that it was on.
  await batteryOf(at, 80);
  expect(await on()).toMatchObject({ exit: 0 });
  await expect.poll(isAwayKnown, WITHIN).toBe(true);
  await daemon.kill();
  await batteryOf(at, 12);
  await expect
    .poll(async () => (await at.owner.call("kernel.away_mode_status", {})).ended, WITHIN)
    .toBe("battery");
  daemon = await startDaemon({ ...env, LANG: "el_GR.UTF-8" });
  await expect.poll(told, WITHIN).toHaveLength(2);
  expect(told()[1]).toContain("λόγω μπαταρίας (με μπαταρία, 12 %)");
  await expect.poll(isAwayKnown, WITHIN).toBe(false);
}, 180_000);
