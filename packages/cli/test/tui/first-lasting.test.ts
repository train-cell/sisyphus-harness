/**
 * The first screen and `/status` say what works without the person (plan §14, H15): the plugins in use, the jobs and the next one, the lasting
 * program and the channel. The kernel, the plugin, the job and the lasting program are the real ones.
 * stands in: the replay server, for a real model, which would cost money.
 */
import { fileURLToPath } from "node:url";
import { afterAll, afterEach, beforeAll, expect, it } from "vitest";
import { closeReplays, says, text } from "../../../runtime/test/support/replay.ts";
import { Changes, folderTexts, HOOK_PLACE, RULE, ruleOf } from "../support/changes.ts";
import { type DaemonProcess, startDaemon } from "../support/daemon-process.ts";
import { Workshop } from "../support/workshop.ts";
import { Opened } from "./support/desk.ts";

const GUARD = fileURLToPath(new URL("../parts/fixtures/guard-hook", import.meta.url));
let shop: Workshop;
const open: Opened[] = [];
let daemon: DaemonProcess | undefined;

beforeAll(async () => {
  shop = await Workshop.open({ keepsSecrets: true });
  await shop.scene([says(text("Έτοιμο."))]);
}, 120_000);
afterAll(async () => {
  await daemon?.kill();
  await closeReplays();
  await shop.close();
});
afterEach(async () => {
  for (const { desk, kernel } of open.splice(0)) {
    await desk.close(5_000);
    await kernel.close();
  }
});

/** What `/status` says now, as one line of words for each row. */
async function status(): Promise<string> {
  const one = open[0] ?? new Opened(shop);
  if (open.length === 0) {
    open.push(one);
    await one.desk.open();
  }
  await one.desk.submit("/status");
  return (one.of("page").at(-1)?.text ?? "").replace(/\s+/g, " ");
}

it("says that nothing is there while nothing is", async () => {
  expect(await status()).toMatch(
    /plugins none in use · no job daemon does not run · WhatsApp is off/,
  );
});

it("counts the plugin in use and not the rule of the person, names the next job, and says that no job begins without the program", async () => {
  const changes = await Changes.in(shop);
  await changes.taught("lesson-1", RULE, ruleOf("Γράφε σύντομα."));
  await changes.tried("grown-guard-1", "grown-guard", folderTexts(GUARD), HOOK_PLACE);
  expect((await shop.cli(["flags", "set", "tools.schedule", "on"])).exit).toBe(0);
  const words = ["cron", "add", "every day at 8", "--does", "Πάρε: Χάπια", "--name", "Χάπια"];
  expect((await shop.cli([...words, "--yes", "--tz", "Europe/Athens"])).exit).toBe(0);
  expect(await status()).toMatch(
    /plugins 1 in use · 1 job, next: Χάπια at \S.*08:00.* daemon does not run, so no job begins by itself: \S+ daemon start · WhatsApp is off/u,
  );
}, 900_000);

it("says that the program works, and that a channel without a phone brings nobody anything", async () => {
  daemon = await startDaemon(shop.env);
  expect(await status()).toMatch(/daemon works · WhatsApp is off/);
  expect((await shop.cli(["flags", "set", "gateway.whatsapp", "on"])).exit).toBe(0);
  expect(await status()).toMatch(/daemon works · WhatsApp is on, and no phone is paired/);
  await shop.cli(["flags", "set", "gateway.whatsapp", "off"]);
});
