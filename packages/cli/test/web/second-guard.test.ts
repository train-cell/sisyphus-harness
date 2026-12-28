/**
 * What still holds when the first guard of a page is gone (plan §10.4, H13 "Review flow"; M7.4 R2, R3, R13, R15). The page sends one press
 * once, names a model whole, and lets go only the edits that it has shown. Here nobody does that: each press comes twice at the same moment
 * with two numbers, and the kernel is asked directly for half a name and for edits that came after the look. The kernel, its store and the
 * `web` command are real.
 */
import { chmodSync, readFileSync, writeFileSync } from "node:fs";
import type { KernelClient } from "@harness/protocol";
import { afterAll, beforeAll, expect, it } from "vitest";
import { ruleId } from "../../src/parts/rules.ts";
import { Changes, RULE, ruleOf, SETTING, settingOf } from "../support/changes.ts";
import { signedIn, startPage, stopPages } from "../support/web-page.ts";
import { Workshop } from "../support/workshop.ts";

let shop: Workshop;
let changes: Changes;
let ask: Awaited<ReturnType<typeof signedIn>>;
beforeAll(async () => {
  shop = await Workshop.open({ keepsSecrets: true });
  changes = await Changes.in(shop);
  ask = await signedIn(await startPage(shop));
}, 120_000);
afterAll(async () => {
  await stopPages();
  await shop.close();
});

let count = 0;
const wish = () => `second-guard-${String(++count).padStart(4, "0")}`;
/** The same press twice at the same moment, as two wishes. */
async function pressedTwice(path: string, body: object): Promise<(number | string)[][]> {
  const press = async () => {
    const said = await ask(path, { method: "POST", body: { command_id: wish(), ...body } });
    const { error } = (await said.json()) as { error?: { code: string } };
    return error === undefined ? [said.status] : [said.status, error.code];
  };
  return Promise.all([press(), press()]);
}
/** The kernel, asked with words that its own types do not allow. */
const plainly = (kernel: KernelClient) =>
  kernel as unknown as { call(method: string, params: object): Promise<unknown> };
const failed = async () =>
  (await shop.at.owner.call("ability.brake", {})).everybody.candidates.length;

it("a yes that comes twice with two numbers is one yes", async () => {
  const sha256 = await changes.waits("ch-twice", SETTING, settingOf(0.6, 3_000));
  const path = "/api/v1/evolve/candidates/ch-twice/approve";
  expect(await pressedTwice(path, { candidate_sha256: sha256 })).toEqual([[200], [200]]);
  const after = await changes.story("ch-twice");
  expect(after.status).toBe("approved");
  expect(await pressedTwice(path, { candidate_sha256: sha256 })).toEqual([[200], [200]]);
  expect(await changes.story("ch-twice")).toEqual(after);
});

it("a way back that comes twice with two numbers takes back one change and leaves the one before it", async () => {
  await changes.taught("lesson-base", RULE, ruleOf("Η βάση."));
  const base = await changes.live(RULE);
  const sha256 = await changes.taught("lesson-top", RULE, ruleOf("Η κορυφή."));
  const said = await pressedTwice(`/api/v1/evolve/rollback/${RULE}`, {
    ...{ reason: "OWNER_UNDO", candidate_id: "lesson-top", candidate_sha256: sha256, later: [] },
  });
  expect(said.filter(([status]) => status === 200).length).toBeGreaterThanOrEqual(1);
  expect((await changes.story("lesson-top")).status).toBe("rolled_back");
  expect((await changes.story("lesson-base")).status).toBe("promoted");
  expect(await changes.live(RULE)).toBe(base);
});

it("the last good state comes back once, and the second press is about a state that is gone", async () => {
  const { owner } = shop.at;
  const { live_sha256: good } = await owner.call("store.last_good", {});
  await owner.call("store.keep_good", { live_sha256: good });
  await changes.taught("lesson-after", ruleId("after"), ruleOf("Μετά την καλή κατάσταση."));
  const { state, live_sha256 } = await owner.call("store.last_good", {});
  const body = { state_id: state?.state_id, live_sha256 };
  await pressedTwice("/api/v1/restore", body);
  const after = await owner.call("store.last_good", {});
  expect(after.live_sha256).toBe(good);
  expect(after.back?.parts).toEqual([]);
  expect((await changes.story("lesson-after")).status).toBe("rolled_back");
  expect(await pressedTwice("/api/v1/restore", body)).toEqual([
    [409, "ERR_STALE_BASE"],
    [409, "ERR_STALE_BASE"],
  ]);
});

it("half the name of a model lets nobody go on, also when the kernel hears it itself", async () => {
  for (const number of [1, 2, 3]) {
    await changes.propose(`ch-half-${number}`, ruleId(`half-${number}`), ruleOf(`Μισή ${number}`));
    await changes.decide(`ch-half-${number}`, "reject");
  }
  const before = await failed();
  expect(before).toBeGreaterThanOrEqual(3);
  const kernel = plainly(shop.at.owner);
  for (const half of [
    { provider_id: "here" },
    { model_id: "one:1b" },
    { model: { provider_id: "here" } },
    { model: { model_id: "one:1b" } },
    { model: "here/one:1b" },
  ])
    await expect(
      kernel.call("ability.release_brake", { command_id: wish(), ...half }),
    ).rejects.toMatchObject({ code: expect.stringMatching(/^ERR_/) });
  expect(await failed()).toBe(before);
});

it("edits that came after the look stay, also when the kernel hears the old digest itself", async () => {
  const part = ruleId("edited");
  await changes.taught("lesson-edited", part, ruleOf("Το αρχικό."));
  const file = changes.liveFile(part, "RULE.md");
  const edit = (text: string) => {
    chmodSync(file, 0o644);
    writeFileSync(file, text);
  };
  edit("Η πρώτη δική μου.\n");
  const { live } = await shop.at.owner.call("store.check_drift", { artifact_id: part });
  edit("Η δεύτερη δική μου.\n");
  await expect(
    shop.at.owner.call("promotion.roll_back", {
      ...{ command_id: wish(), candidate_id: "lesson-edited", reason: "OWNER_UNDO" },
      ...{ with_later: false, edited_sha256: live },
    }),
  ).rejects.toMatchObject({ code: expect.stringMatching(/^ERR_/) });
  expect(readFileSync(file, "utf8")).toBe("Η δεύτερη δική μου.\n");
  expect((await changes.story("lesson-edited")).status).toBe("promoted");
});
