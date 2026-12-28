/**
 * The owner lets the harness try changes again after a month that has cost more than it saved (plan §10.5, M7.4 R10), over the real kernel
 * with its own clock and the real `web` command. What they end is the pause that their page has shown, and no newer one.
 */
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { EvolutionAccounts } from "@harness/protocol";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { Changes, ruleOf } from "../support/changes.ts";
import { signedIn, startPage, stopPages } from "../support/web-page.ts";
import { Workshop } from "../support/workshop.ts";

const PATH = "/api/v1/evolve/go-on";
const DAY = 24 * 60 * 60 * 1000;
const folder = mkdtempSync(join(tmpdir(), "go-on-"));
const clock = join(folder, "clock");
const pass = (days: number) => writeFileSync(clock, String(days * DAY));

let shop: Workshop;
let changes: Changes;
let page: Awaited<ReturnType<typeof startPage>>;
let ask: Awaited<ReturnType<typeof signedIn>>;
beforeAll(async () => {
  pass(0);
  vi.stubEnv("HARNESS_CLOCK", clock);
  shop = await Workshop.open({ keepsSecrets: true });
  changes = await Changes.in(shop);
  page = await startPage(shop);
  ask = await signedIn(page);
}, 120_000);
afterAll(async () => {
  await stopPages();
  await shop.close();
  vi.unstubAllEnvs();
  rmSync(folder, { recursive: true, force: true });
});

const pauseNow = async () => {
  const said = await ask("/api/v1/evolve/economics");
  return ((await said.json()) as { data: EvolutionAccounts }).data.pause;
};
let count = 0;
const wish = () => `go-on-${String(++count).padStart(5, "0")}`;
async function goOn(body: Record<string, unknown>) {
  const said = await ask(PATH, { method: "POST", body });
  const json = (await said.json()) as {
    data?: { ended: { began_at: string } | null };
    error?: { code: string };
  };
  return { status: said.status, data: json.data, code: json.error?.code };
}
/** A trial that the harness begins by itself. */
const trial = (name: string) => changes.propose(`cand-${name}`, `rule.${name}`, ruleOf(name));
const waits = (name: string) =>
  expect(trial(name)).rejects.toMatchObject({ code: "ERR_MONTH_NEGATIVE" });
/** The month ends and has not paid, so the next trial does not begin. Gives when the pause began, as the page reads it. */
async function badMonth(name: string, days: number): Promise<string> {
  await changes.spends(`run-compare-${name}`, 300);
  pass(days);
  await waits(name);
  return (await pauseNow())?.began_at ?? "no pause";
}

let first = "";

it("while nothing waits, there is nothing that a page could have shown, so nothing is ended", async () => {
  expect(await pauseNow()).toBeNull();
  const refused = await goOn({ command_id: wish(), began_at: "2026-12-01T00:00:00.000Z" });
  expect([refused.status, refused.code]).toEqual([409, "ERR_STALE_BASE"]);
  const unread = await goOn({ command_id: wish(), began_at: null });
  expect([unread.status, unread.code]).toEqual([409, "ERR_STALE_BASE"]);
});

it("the pause ends with the word of the owner about the one that they have read, and a trial begins again", async () => {
  first = await badMonth("first", 31);
  const nameless = await goOn({ command_id: wish() });
  expect([nameless.status, nameless.code]).toEqual([400, "ERR_INVALID_REQUEST"]);
  const other = await goOn({ command_id: wish(), began_at: "2026-12-01T00:00:00.000Z" });
  expect([other.status, other.code]).toEqual([409, "ERR_STALE_BASE"]);
  await waits("first");

  const command_id = wish();
  const done = await goOn({ command_id, began_at: first });
  expect([done.status, done.data?.ended?.began_at]).toEqual([200, first]);
  expect(await pauseNow()).toBeNull();
  await trial("first");
  // An answer that was lost on its way is given again. With other words it is another wish under the same name.
  expect(await goOn({ command_id, began_at: first })).toEqual(done);
  const changed = await goOn({ command_id, began_at: "2026-12-01T00:00:00.000Z" });
  expect([changed.status, changed.code]).toEqual([409, "ERR_COMMAND_CONFLICT"]);
});

it("the pause of a later month is another one: a page that still shows the old one does not end it", async () => {
  const second = await badMonth("second", 62);
  expect(second).not.toBe(first);
  const late = await goOn({ command_id: wish(), began_at: first });
  expect([late.status, late.code]).toEqual([409, "ERR_STALE_BASE"]);
  expect((await pauseNow())?.began_at).toBe(second);
  await waits("second");
  expect((await goOn({ command_id: wish(), began_at: second })).status).toBe(200);
  await trial("second");
});

it("somebody who has not signed in ends nothing", async () => {
  const third = await badMonth("third", 93);
  const said = await fetch(`${page.origin}${PATH}`, {
    method: "POST",
    headers: { origin: page.origin, "content-type": "application/json" },
    body: JSON.stringify({ command_id: wish(), began_at: third }),
  });
  expect(said.status).toBe(401);
  expect((await pauseNow())?.began_at).toBe(third);
});

it("a pause whose record nobody can read any more has no moment, and the owner still gets out of it", async () => {
  changes.damage("owner", "UPDATE economy_pauses SET began_at = '-' WHERE ended_by IS NOT ?");
  expect((await pauseNow())?.began_at).toBeNull();
  const done = await goOn({ command_id: wish(), began_at: null });
  expect(done.status).toBe(200);
  expect(await pauseNow()).toBeNull();
  await trial("third");
});
