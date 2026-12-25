/**
 * A person looks for a conversation from the page: by words, by the branch, by how its run has ended and by the time (plan H13 "History").
 * The page, the runs, the ledger and the project are real. stands in: the replay server, for a real model, which would cost money.
 */
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { says, text } from "../../../runtime/test/support/replay.ts";
import { signedIn, startPage, stopPages } from "../support/web-page.ts";
import { Workshop } from "../support/workshop.ts";

let shop: Workshop;
let ask: Awaited<ReturnType<typeof signedIn>>;
let run = { run_id: "", session_id: "" };

beforeAll(async () => {
  shop = await Workshop.open();
  await shop.scene([says(text("Ο φάρος ανάβει στις οκτώ."))]);
  ask = await signedIn(await startPage(shop));
  const begun = await ask("/api/v1/runs", {
    method: "POST",
    body: { command_id: "history-1", goal: "Πες μου για τον φάρο", mode: "ask" },
  });
  run = ((await begun.json()) as { data: typeof run }).data;
  await vi.waitFor(
    async () =>
      expect((await shop.at.system.call("run.get", { run_id: run.run_id })).state).toBe(
        "succeeded",
      ),
    { timeout: 60_000, interval: 200 },
  );
}, 120_000);
afterAll(async () => {
  await stopPages();
  await shop.close();
});

/** The conversations in which something was found, each once. */
async function found(words: Readonly<Record<string, string>>): Promise<string[]> {
  const response = await ask(`/api/v1/sessions/search?${new URLSearchParams(words)}`);
  expect(response.status).toBe(200);
  const { data } = (await response.json()) as { data: { items: { session_id: string }[] } };
  return [...new Set(data.items.map((one) => one.session_id))];
}

it("finds it by its words, with and without the marks of the letters", async () => {
  expect(await found({ q: "φάρος" })).toEqual([run.session_id]);
  expect(await found({ q: "φαρος" })).toEqual([run.session_id]);
  expect(await found({ q: "ξενοδοχείο" })).toEqual([]);
});

it("narrows it by branch, by the end of the run, by the conversation and by the time", async () => {
  const q = "φάρος";
  const { git_branch } = await shop.at.system.call("ledger.session_get", {
    session_id: run.session_id,
  });
  expect(git_branch).not.toBeNull();
  expect(await found({ q, branch: git_branch ?? "" })).toEqual([run.session_id]);
  expect(await found({ q, branch: "κλάδος/άλλος" })).toEqual([]);
  expect(await found({ q, outcome: "succeeded" })).toEqual([run.session_id]);
  expect(await found({ q, outcome: "failed" })).toEqual([]);
  expect(await found({ q, session_id: run.session_id })).toEqual([run.session_id]);
  expect(await found({ q, session_id: "session-nobody" })).toEqual([]);
  const [past, future] = ["2020-01-01T00:00:00.000Z", "2199-01-01T00:00:00.000Z"];
  expect(await found({ q, since: past, until: future })).toEqual([run.session_id]);
  expect(await found({ q, until: past })).toEqual([]);
  expect(await found({ q, since: future })).toEqual([]);
});

it("says when a word of the question is wrong, and never answers as if it had not been there", async () => {
  for (const wrong of ["outcome=great", "since=yesterday", "until=2026-01-01", "brnch=main"]) {
    const response = await ask(`/api/v1/sessions/search?q=x&${wrong}`);
    expect([wrong, response.status]).toEqual([wrong, 400]);
  }
});
