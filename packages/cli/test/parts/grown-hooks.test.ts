/**
 * A hook that the store has live (plan §12, point 4). It is one more folder of hooks: it runs only after the owner's yes to exactly its
 * digest. A new version needs a new yes; an undo or rollback to another version blocks it; putting it away takes the yes back.
 * stands in: the word of the gate is written by `Changes`, as in `changes.ts`. Everything after the word is the kernel's own work.
 */
import { existsSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, afterEach, beforeAll, expect, it } from "vitest";
import { closeReplays, says, text } from "../../../runtime/test/support/replay.ts";
import { Changes, folderTexts, HOOK_PLACE } from "../support/changes.ts";
import { Workshop, writes } from "../support/workshop.ts";

const FIXTURE = fileURLToPath(new URL("./fixtures/guard-hook", import.meta.url));
const HOOK = "grown-guard";
const GUARD = readFileSync(join(FIXTURE, "guard.mjs"), "utf8");

let shop: Workshop;
let changes: Changes;

beforeAll(async () => {
  shop = await Workshop.open({ keepsSecrets: true });
  changes = await Changes.in(shop);
  await shop.scene([says(text("Έτοιμο."))]);
  await changes.tried("grown-guard-1", HOOK, folderTexts(FIXTURE), HOOK_PLACE);
}, 600_000);
afterEach(closeReplays);
afterAll(() => shop.close());

const hooks = async () =>
  ((await shop.cli(["hooks", "--json"])).json() as { hooks: { hook_id: string; state: string }[] })
    .hooks;
const stateOf = async (id: string) => (await hooks()).find(({ hook_id }) => hook_id === id)?.state;

/** One run that tries to write γ.txt. Returns whether the file is there afterwards. */
async function writeGamma(): Promise<boolean> {
  rmSync(shop.inProject("γ.txt"), { force: true });
  await shop.scene([writes("γ.txt", "x"), says(text("Έτοιμο."))]);
  const done = await shop.cli(["run", "Γράψε", "-m", "accept-edits"]);
  expect(done.exit, done.out + done.err).toBe(0);
  return existsSync(shop.inProject("γ.txt"));
}

it("is a hook of the store, and runs only after the owner's yes to exactly its digest", async () => {
  expect(await stateOf(HOOK)).toBe("off");
  expect(await writeGamma()).toBe(true);

  const yes = await shop.cli(["hooks", "approve", HOOK, "--yes"]);
  expect([yes.exit, await stateOf(HOOK)]).toEqual([0, "ready"]);
  expect(await writeGamma()).toBe(false);
  expect((await shop.cli(["inspect", "last", "--turn", "2"])).out).toContain(
    `${HOOK} at PreToolUse: deny, όχι το γ`,
  );
});

it("a new version of it is blocked until the owner says yes to that version", async () => {
  await changes.tried(
    "grown-guard-2",
    HOOK,
    { ...folderTexts(FIXTURE), "guard.mjs": `${GUARD}// νέο\n` },
    HOOK_PLACE,
  );
  expect(await stateOf(HOOK)).toBe("blocked");
  // A blocked guard refuses instead of being forgotten, so the write does not land.
  expect(await writeGamma()).toBe(false);

  const yes = await shop.cli(["hooks", "approve", HOOK, "--yes"]);
  expect([yes.exit, await stateOf(HOOK)]).toEqual([0, "ready"]);
  expect(await writeGamma()).toBe(false);
});

it("an undo that brings back an earlier version blocks it, until the owner says yes to that one", async () => {
  const back = await shop.cli(["rollback", HOOK, "--yes"]);
  expect(back.exit, back.out + back.err).toBe(0);
  expect(await stateOf(HOOK)).toBe("blocked");
  expect(await writeGamma()).toBe(false);

  const yes = await shop.cli(["hooks", "approve", HOOK, "--yes"]);
  expect([yes.exit, await stateOf(HOOK)]).toEqual([0, "ready"]);
  expect(await writeGamma()).toBe(false);
});

it("put away, it is no hook and its yes is taken back, so it is asked for again when it comes back", async () => {
  const off = await shop.cli(["plugin", "off", HOOK]);
  expect(off.exit, off.out + off.err).toBe(0);
  expect(await stateOf(HOOK)).toBeUndefined();
  expect(await writeGamma()).toBe(true);

  const on = await shop.cli(["plugin", "on", HOOK]);
  expect(on.exit, on.out + on.err).toBe(0);
  expect(await stateOf(HOOK)).toBe("off");
  expect(await writeGamma()).toBe(true);
});
