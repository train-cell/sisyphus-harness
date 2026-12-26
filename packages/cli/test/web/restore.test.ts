/**
 * The restore of the last good state through the page's API, with the real kernel, store and `web` command (plan Appendix J4; M7.4
 * step 0e). The changes come from the test (`Changes`): lessons that a person has taught, which are in use at once. The good state is
 * kept by the owner (`store.keep_good`), as the terminal keeps it.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { afterAll, beforeAll, expect, it } from "vitest";
import { Changes, RULE, ruleOf } from "../support/changes.ts";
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

interface Preview {
  readonly live_sha256: string;
  readonly state: { readonly state_id: string } | null;
  readonly back: { readonly parts: unknown[]; readonly left: unknown[] } | null;
}
interface Done {
  readonly state_id: string;
  readonly parts: { readonly artifact_id: string }[];
  readonly left: { readonly artifact_id: string; readonly code: string }[];
}

const preview = async (): Promise<Preview> =>
  ((await (await ask("/api/v1/restore/preview")).json()) as { data: Preview }).data;

async function restore(body: object) {
  const response = await ask("/api/v1/restore", { method: "POST", body });
  const json = (await response.json()) as { data?: Done; error?: { code: string } };
  return { status: response.status, data: json.data, code: json.error?.code };
}

/** Keeps the live version as the good state, then moves the live version on by a lesson: the restore has something to bring back. */
async function keptAndMoved(first: readonly [string, string], second: readonly [string, string]) {
  await changes.taught(first[0], RULE, ruleOf(first[1]));
  const kept = await preview();
  await shop.at.owner.call("store.keep_good", { live_sha256: kept.live_sha256 });
  const state = (await preview()).state;
  expect(state).not.toBeNull();
  await changes.taught(second[0], RULE, ruleOf(second[1]));
  const moved = await preview();
  expect(moved.live_sha256).not.toBe(kept.live_sha256);
  expect(moved.back).not.toBeNull();
  return { kept, moved, state_id: state?.state_id };
}

it("the last good state comes back in one step: the live version is that of the state, and nothing is left to bring back", async () => {
  const { kept, moved, state_id } = await keptAndMoved(
    ["lesson-good", "Γράφε σύντομα"],
    ["lesson-later", "Γράφε πιο σύντομα"],
  );
  const done = await restore({
    command_id: "restore-good-0001",
    state_id,
    live_sha256: moved.live_sha256,
  });
  expect(done.status).toBe(200);
  expect(done.data?.parts.map(({ artifact_id }) => artifact_id)).toEqual([RULE]);
  const after = await preview();
  expect(after.live_sha256).toBe(kept.live_sha256);
  // Nothing is left to bring back: the preview still names the good state, and its two lists are empty (the kernel gives null only without a state).
  expect(after.back?.parts).toEqual([]);
  expect(after.back?.left).toEqual([]);
});

it("a repeated command after the restore answers its first answer again, and the same command with another digest is a conflict", async () => {
  const { moved, state_id } = await keptAndMoved(
    ["lesson-twice-a", "Γράφε με λίγες λέξεις"],
    ["lesson-twice-b", "Γράφε με ένα βήμα"],
  );
  const body = { command_id: "restore-twice-0001", state_id, live_sha256: moved.live_sha256 };
  const first = await restore(body);
  expect(first.status).toBe(200);
  // The restore moved the live version, so the preview names another digest now. The same command still gets its first answer.
  const current = await preview();
  expect(current.live_sha256).not.toBe(moved.live_sha256);
  const again = await restore(body);
  expect([again.status, again.data]).toEqual([200, first.data]);
  // The same command with another digest is another wish, and the command ID refuses it.
  const other = await restore({ ...body, live_sha256: current.live_sha256 });
  expect([other.status, other.code]).toEqual([409, "ERR_COMMAND_CONFLICT"]);
});

it("a new command that names the live version from before the restore is refused as stale, and nothing moves", async () => {
  const { kept, moved, state_id } = await keptAndMoved(
    ["lesson-stale-a", "Γράφε καθαρά"],
    ["lesson-stale-b", "Γράφε με ηρεμία"],
  );
  const first = await restore({
    command_id: "restore-stale-0001",
    state_id,
    live_sha256: moved.live_sha256,
  });
  expect(first.status).toBe(200);
  // The restore has moved the live version back to the good state. A new command that names the version from before it is refused.
  const stale = await restore({
    command_id: "restore-stale-0002",
    state_id,
    live_sha256: moved.live_sha256,
  });
  expect([stale.status, stale.code]).toEqual([409, "ERR_STALE_BASE"]);
  expect((await preview()).live_sha256).toBe(kept.live_sha256);
});

it("a file that a person has edited stays where it is, and the answer names it", async () => {
  const { state_id } = await keptAndMoved(
    ["lesson-own-a", "Γράφε μόνο ελληνικά"],
    ["lesson-own-b", "Γράφε με σεβασμό"],
  );
  const edited = "---\nname: κανόνας\n---\n- Το χέρι του ατόμου.\n";
  writeFileSync(changes.liveFile(RULE, "RULE.md"), edited);
  const seen = await preview();
  expect(seen.back).not.toBeNull();

  const done = await restore({
    command_id: "restore-edited-0001",
    state_id,
    live_sha256: seen.live_sha256,
  });
  expect(done.status).toBe(200);
  expect(done.data?.left.map(({ artifact_id }) => artifact_id)).toEqual([RULE]);
  expect(done.data?.parts).toEqual([]);
  expect(readFileSync(changes.liveFile(RULE, "RULE.md"), "utf8")).toBe(edited);
});
