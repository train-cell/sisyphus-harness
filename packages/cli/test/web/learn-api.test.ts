/**
 * The answers of the Learn page that need the record of the gate: the candidate with its story (M7.4 step 0a). The kernel, its
 * store, the `web` command and the terminal are real. The word of the gate and the changes come from the test (`Changes`).
 */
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

beforeAll(async () => {
  shop = await Workshop.open({ keepsSecrets: true });
  changes = await Changes.in(shop);
  ask = await signedIn(await startPage(shop));
}, 120_000);
afterAll(async () => {
  await stopPages();
  await shop.close();
});

interface CandidateView {
  readonly candidate_id: string;
  readonly decision: { readonly decision: string; readonly candidate_id: string } | null;
  readonly standing: string;
  readonly story: {
    readonly candidate_id: string;
    readonly status: string;
    readonly waits_for: string | null;
  };
}

const candidate = async (id: string) => {
  const response = await ask(`/api/v1/evolve/candidates/${id}`);
  const body = (await response.json()) as {
    data?: CandidateView;
    error?: { code: string };
  };
  return { status: response.status, ...body };
};

it("a correction that waits for the yes has no decision of the gate, and its story says where it stands", async () => {
  await changes.propose("taught-story-1", RULE, ruleOf("Γράφε σύντομα"), "lesson-story");
  const { status, data } = await candidate("taught-story-1");
  expect(status).toBe(200);
  expect(data?.candidate_id).toBe("taught-story-1");
  expect(data?.decision).toBeNull();
  expect(data?.story.candidate_id).toBe("taught-story-1");
  // The kernel calls it staged. For the person it waits for the yes from the beginning (`standingOf`), as the queue shows it.
  expect(data?.story.status).toBe("staged");
  expect(data?.standing).toBe("awaiting_approval");
  // The kernel leaves `waits_for` empty for a correction in this state; the standing above is what the person is asked.
  expect(data?.story.waits_for).toBeNull();
});

it("a change that the gate has not judged yet has no decision, and its story says it is staged", async () => {
  await changes.propose("unjudged-story-1", SWITCHES, switchesOf({ "tools.schema.lazy": true }));
  const { status, data } = await candidate("unjudged-story-1");
  expect(status).toBe(200);
  expect(data?.decision).toBeNull();
  expect(data?.story.candidate_id).toBe("unjudged-story-1");
  expect(data?.story.status).toBe("staged");
  expect(data?.standing).toBe("staged");
});

it("a change that the gate has judged keeps its decision next to the story", async () => {
  await changes.propose("judged-story-1", SETTING, settingOf(0.6, 700));
  await changes.decide("judged-story-1", "accept");
  const { status, data } = await candidate("judged-story-1");
  expect(status).toBe(200);
  expect(data?.decision?.candidate_id).toBe("judged-story-1");
  expect(data?.decision?.decision).toBe("accept");
  expect(data?.story.candidate_id).toBe("judged-story-1");
});

it("a candidate that the kernel does not have is not found, and nothing is made up", async () => {
  const { status, error } = await candidate("cand-unknown-story");
  expect([status, error?.code]).toEqual([404, "ERR_NOT_FOUND"]);
});

it("the release of one model lets nobody else go on", async () => {
  // Nobody has signed these three, so they count for everybody and for no model.
  await shop.at.owner.call("ability.release_brake", { command_id: "brake-begins-anew" });
  for (const number of [1, 2, 3]) {
    const id = `ch-nobody-${number}`;
    await changes.propose(id, `rule.nobody${number}`, ruleOf(`Κακή ιδέα ${number}`));
    await changes.decide(id, "reject");
  }
  const failed = async () =>
    (await shop.at.owner.call("ability.brake", {})).everybody.candidates.length;
  expect(await failed()).toBe(3);
  const release = (body: object) => ask("/api/v1/brake/release", { method: "POST", body });
  const one = { command_id: "release-only-one", provider_id: "here", model_id: "one:1b" };
  expect((await release(one)).status).toBe(200);
  expect(await failed()).toBe(3);
  expect((await release({ command_id: "release-all-of-them" })).status).toBe(200);
  expect(await failed()).toBe(0);
});
