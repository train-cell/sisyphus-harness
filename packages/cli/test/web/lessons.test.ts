/**
 * What waits for the yes of a person, on the page and in the terminal: a change that the gate has accepted, and a correction that the
 * person has taught, which no gate looks at. The kernel, its store, the `web` command and the terminal are real. The word of the gate comes
 * from the test (`Changes`).
 */
import { readFileSync } from "node:fs";
import { afterAll, beforeAll, expect, it } from "vitest";
import {
  Changes,
  RULE,
  ruleOf,
  SETTING,
  SWITCHES,
  settingOf,
  switchesOf,
} from "../support/changes.ts";
import { signedIn, startPage, stopPages } from "../support/web-page.ts";
import { Workshop } from "../support/workshop.ts";

let shop: Workshop;
let changes: Changes;
let ask: Awaited<ReturnType<typeof signedIn>>;
let commands = 0;

beforeAll(async () => {
  shop = await Workshop.open({ keepsSecrets: true });
  changes = await Changes.in(shop);
  ask = await signedIn(await startPage(shop));
}, 120_000);
afterAll(async () => {
  await stopPages();
  await shop.close();
});

interface Queue {
  readonly items: { readonly candidate: { candidate_id: string; status: string } }[];
  readonly next_cursor: string | null;
  readonly has_more: boolean;
}
const queue = async (words: string) => {
  const response = await ask(`/api/v1/evolve/queue?${words}`);
  return { status: response.status, ...((await response.json()) as { data: Queue }) };
};
const ids = ({ items }: Queue) => items.map(({ candidate }) => candidate.candidate_id);
const waiting = async () => ids((await queue("status=awaiting_approval")).data);
/** What the terminal would ask the person about. */
const inTerminal = async () => {
  const { json } = await shop.cli(["evolve", "--json"]);
  return json() as unknown;
};
async function say(id: string, word: "approve" | "reject", body: object) {
  const command_id = `cmd-lessons-${++commands}`;
  const at = `/api/v1/evolve/candidates/${id}/${word}`;
  const response = await ask(at, { method: "POST", body: { command_id, ...body } });
  const { data, error } = (await response.json()) as {
    data?: { status: string };
    error?: { code: string };
  };
  return { status: response.status, now: data?.status, code: error?.code };
}

it("a correction of the person waits beside the changes of the gate, and a change that is still tested does not", async () => {
  const lesson = await changes.propose("taught-1", RULE, ruleOf("Γράφε σύντομα"), "lesson-short");
  const setting = await changes.propose("tested-1", SETTING, settingOf(0.6, 700));
  await changes.propose("untested-1", SWITCHES, switchesOf({ "tools.schema.lazy": true }));
  expect(await waiting()).toEqual(["taught-1"]);
  await changes.decide("tested-1", "accept");
  await changes.step("promotion.start_shadow", "tested-1", "pilot");
  // The newest first, whichever of the two ways they came.
  expect(await waiting()).toEqual(["tested-1", "taught-1"]);
  expect(JSON.stringify(await inTerminal())).toContain("taught-1");

  const one = await queue("status=awaiting_approval&limit=1");
  expect(ids(one.data)).toEqual(["tested-1"]);
  expect(one.data).toMatchObject({ has_more: true, next_cursor: null });
  const both = await queue("status=awaiting_approval&limit=2");
  expect(both.data).toMatchObject({ has_more: false });
  expect(ids((await queue(`status=awaiting_approval&artifact_id=${RULE}`)).data)).toEqual([
    "taught-1",
  ]);
  // This list is put together from several of the kernel, so no cursor of theirs goes on in it.
  expect((await queue("status=awaiting_approval&cursor=x")).status).toBe(400);

  // A yes is for the version that was read, and for no other one.
  const other = await say("taught-1", "approve", { candidate_sha256: setting });
  expect(other.status).toBeGreaterThanOrEqual(400);
  expect(await changes.live(RULE)).toBeNull();
  expect(await waiting()).toContain("taught-1");

  // The yes to a correction puts it into use at once. The other change is watched first.
  const body = { command_id: "yes-to-a-lesson", candidate_sha256: lesson };
  const yes = await say("taught-1", "approve", body);
  expect(yes).toMatchObject({ status: 200, now: "promoted" });
  expect(await changes.live(RULE)).toBe(lesson);
  expect(readFileSync(changes.liveFile(RULE, "RULE.md"), "utf8")).toContain("Γράφε σύντομα");
  expect(await say("taught-1", "approve", body)).toEqual(yes);
  expect(await say("tested-1", "approve", { candidate_sha256: setting })).toMatchObject({
    status: 200,
    now: "approved",
  });
  expect(await changes.live(SETTING)).toBeNull();
  expect(await waiting()).toEqual([]);
}, 180_000);

it("a no to a correction ends it, and what was in use stays", async () => {
  const before = await changes.live(RULE);
  const digest = await changes.propose("taught-2", RULE, ruleOf("Γράφε πολλά"), "lesson-long");
  expect(await waiting()).toEqual(["taught-2"]);
  expect(await say("taught-2", "reject", { reason: "δεν το εννοούσα" })).toMatchObject({
    status: 200,
    now: "rejected",
  });
  expect(await waiting()).toEqual([]);
  expect(await changes.live(RULE)).toBe(before);
  // Nobody can say yes to it any more.
  expect((await say("taught-2", "approve", { candidate_sha256: digest })).status).toBe(409);
  expect(await changes.live(RULE)).toBe(before);
}, 120_000);
