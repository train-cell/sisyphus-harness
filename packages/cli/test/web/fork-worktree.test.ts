/**
 * The next task of a fork can begin in a worktree of its own (plan H13, card M7.3 "also into a new worktree"): the page sends the task to
 * the conversation of the fork with the mode worktree, and the run works in a copy of the project. The page, the kernel and the copy are
 * real. stands in: the replay server, for a real model, which would cost money.
 */
import { existsSync, rmSync } from "node:fs";
import { afterAll, beforeAll, expect, it } from "vitest";
import { says, text } from "../../../runtime/test/support/replay.ts";
import { signedIn, startPage, stopPages } from "../support/web-page.ts";
import { Workshop } from "../support/workshop.ts";

let shop: Workshop;
let ask: Awaited<ReturnType<typeof signedIn>>;
let commands = 0;

beforeAll(async () => {
  shop = await Workshop.open();
  await shop.scene([says(text("Έτοιμο."))]);
  ask = await signedIn(await startPage(shop));
}, 120_000);
afterAll(async () => {
  await stopPages();
  await shop.close();
});

async function post<T>(path: string, body: object = {}) {
  const command_id = `cmd-fork-worktree-${++commands}`;
  const response = await ask(`/api/v1${path}`, { method: "POST", body: { command_id, ...body } });
  return { status: response.status, ...((await response.json()) as { data: T }) };
}
type Begun = { run_id: string; session_id: string };
const ended = (run_id: string) =>
  expect
    .poll(async () => (await shop.at.system.call("run.get", { run_id })).state)
    .toBe("succeeded");

it("the next task of a fork begins in a worktree of its own, in the conversation of the fork", async () => {
  await shop.modelSays([says(text("Το πρώτο είναι έτοιμο."))]);
  const first = await post<Begun>("/runs", { goal: "Φτιάξε το πρώτο", mode: "accept_edits" });
  await ended(first.data.run_id);

  const made = await post<{ session_id: string }>(`/sessions/${first.data.session_id}/fork`, {
    turn: 1,
  });
  expect(made.status).toBe(201);
  const fork = made.data.session_id;

  await shop.modelSays([says(text("Στο αντίγραφο."))]);
  const next = await post<Begun>(`/sessions/${fork}/messages`, {
    text: "Κάνε το αλλιώς",
    mode: "worktree",
  });
  expect(next.status).toBe(201);
  // The task is in the conversation of the fork, and not in a conversation of its own.
  expect(next.data.session_id).toBe(fork);
  await ended(next.data.run_id);

  const { contract } = await shop.at.system.call("run.get", { run_id: next.data.run_id });
  expect(contract.mode).toBe("worktree");
  // The run works in a copy of the project, and the project itself is not the place of the run.
  expect(contract.project.root).not.toBe(shop.root);
  expect(existsSync(contract.project.root)).toBe(true);
}, 180_000);

it("a project without git has no copy of its own to work in: the page says why, and no run begins", async () => {
  const { system } = shop.at;
  await shop.scene([says(text("Χωρίς git."))]);
  rmSync(shop.inProject(".git"), { recursive: true });
  const page = await signedIn(await startPage(shop));
  const send = async (path: string, body: object) => {
    const command_id = `cmd-no-git-${++commands}`;
    const response = await page(`/api/v1${path}`, {
      method: "POST",
      body: { command_id, ...body },
    });
    return { status: response.status, body: await response.json() };
  };
  const first = (await send("/runs", { goal: "Πες κάτι", mode: "ask" })).body as { data: Begun };
  await ended(first.data.run_id);
  const { session_id } = first.data;
  const next = await send(`/sessions/${session_id}/messages`, { text: "Αλλιώς", mode: "worktree" });
  expect(next.status).toBeGreaterThanOrEqual(400);
  expect(next.status).toBeLessThan(500);
  expect(next.body).toMatchObject({ ok: false, error: { message: expect.stringMatching(/git/) } });
  expect((await system.call("run.list", { session_id, limit: 10 })).runs).toHaveLength(1);
});
