/**
 * Every place that asks for the hooks finds the ones that the store has live too (plan §12, H5): the try of a lesson, whose guard would refuse
 * every step if its folder were missing, and the page, which would tell the owner that a guard at work does not run.
 * stands in: the word of the gate (`Changes`) and the replay server for a real model. Everything else is the program's own.
 */
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, expect, it } from "vitest";
import { closeReplays, says, text } from "../../../runtime/test/support/replay.ts";
import { Changes, folderTexts, HOOK_PLACE } from "../support/changes.ts";
import {
  IN_GREEK,
  INSTALL,
  runWithYes,
  triesOf,
  WITHOUT,
  withIt,
  YES,
} from "../support/lessons.ts";
import { signedIn, startPage, stopPages } from "../support/web-page.ts";
import { Workshop, writes } from "../support/workshop.ts";

const GUARD = fileURLToPath(new URL("./fixtures/guard-hook", import.meta.url));
const HOOK = "grown-guard";

let shop: Workshop;

beforeAll(async () => {
  shop = await Workshop.open({ keepsSecrets: true });
  const changes = await Changes.in(shop);
  await shop.scene([says(text("Έτοιμο."))]);
  await changes.tried("grown-guard-1", HOOK, folderTexts(GUARD), HOOK_PLACE);
  const yes = await shop.cli(["hooks", "approve", HOOK, "--yes"]);
  expect(yes.exit, yes.out + yes.err).toBe(0);
}, 900_000);
afterAll(async () => {
  await stopPages();
  await shop.close();
  await closeReplays();
});

/** How the calls of a run have ended, in their order: "ok", or the code of the refusal. */
async function endsOf(run_id: string): Promise<string[]> {
  const { events } = await shop.at.system.call("run.events", { run_id, after_seq: 0, limit: 500 });
  return events
    .filter(({ event_type }) => event_type === "tool_result")
    .map(({ payload }) => payload as { ok?: unknown; code?: string })
    .map(({ ok, code }) => (ok === true ? "ok" : String(code)));
}

it("the try of a lesson has the live guard: it refuses what it guards, and nothing else", async () => {
  expect((await shop.cli(["learn", "on"])).exit).toBe(0);
  await shop.scene([...WITHOUT]);
  expect((await runWithYes(shop, ["run", INSTALL])).exit).toBe(0);
  const free = writes("β.txt", "x\n", "w1");
  const guarded = writes("γ.txt", "x\n", "w2");
  await shop.modelSays([YES, free, guarded, ...WITHOUT, free, guarded, ...withIt("pnpm")]);
  const said = await runWithYes(shop, ["run", IN_GREEK.correction, "--continue"]);
  expect(said.exit, said.out + said.err).toBe(0);
  const tries = await triesOf(shop);
  expect(tries).toHaveLength(2);
  for (const { run_id } of tries)
    expect((await endsOf(run_id)).slice(0, 2)).toEqual(["ok", "ERR_HOOK_DENIED"]);
}, 300_000);

it("the page lists the live guard as the command does", async () => {
  const listed = (await shop.cli(["hooks", "--json"])).json() as {
    hooks: { hook_id: string; state: string }[];
  };
  const ofCommand = listed.hooks.find(({ hook_id }) => hook_id === HOOK);
  expect(ofCommand?.state).toBe("ready");
  const ask = await signedIn(await startPage(shop));
  const response = await ask("/api/v1/hooks");
  const { data } = (await response.json()) as {
    data: { hooks: { hook_id: string; state: string; problem: string | null }[] };
  };
  expect(data.hooks.find(({ hook_id }) => hook_id === HOOK)).toMatchObject({
    state: "ready",
    problem: null,
    security: true,
  });
  expect(data.hooks.map(({ hook_id }) => hook_id).sort()).toEqual(
    listed.hooks.map(({ hook_id }) => hook_id).sort(),
  );
}, 120_000);
