/**
 * A person makes the conversation of a session shorter from the page (plan Appendix C): the wish waits in the ledger, the run that works or
 * the next one takes it before its next request, and the window need not be full for it. The page, the runs, the kernel and the snapshots
 * are real. stands in: the replay server, for a real model, which would cost money.
 */
import { writeFileSync } from "node:fs";
import { afterAll, beforeAll, expect, it } from "vitest";
import { args, call, calls, says, text } from "../../../runtime/test/support/replay.ts";
import { signedIn, startPage, stopPages } from "../support/web-page.ts";
import { bash, Workshop } from "../support/workshop.ts";

const OLD = "γραμμή 77 του αρχείου";
const read = (path: string, id: string) => calls(call(id, "read"), args({ path }));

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
  const command_id = `cmd-shorten-${++commands}`;
  const response = await ask(`/api/v1${path}`, { method: "POST", body: { command_id, ...body } });
  return { status: response.status, ...((await response.json()) as { data: T }) };
}
type Begun = { run_id: string; session_id: string };
const ended = (run_id: string) =>
  expect
    .poll(async () => (await shop.at.system.call("run.get", { run_id })).state)
    .toBe("succeeded");

function longFile(): void {
  const lines = Array.from({ length: 150 }, (_, at) => `γραμμή ${at} του αρχείου`);
  writeFileSync(shop.inProject("μεγάλο.txt"), `${lines.join("\n")}\n`);
}

it("the run that works does it before its next request, and only once", async () => {
  longFile();
  const server = await shop.modelSays([
    read("μεγάλο.txt", "c1"),
    bash("sleep 5; echo ένα", "c2"),
    bash("echo δύο", "c3"),
    says(text("Το διάβασα.")),
  ]);
  const begun = await post<Begun>("/runs", { goal: "Διάβασε το αρχείο", mode: "accept_edits" });
  const { run_id, session_id } = begun.data;
  const requests = () => server.player.requests.map((one) => JSON.stringify(one));
  await expect.poll(() => requests().length).toBe(2);
  const at = `/sessions/${session_id}/compact`;
  const asked = await post(at);
  expect(asked).toMatchObject({ status: 202, data: { run_id } });
  await ended(run_id);

  const [, before = "", after = ""] = requests();
  expect(before).toContain(OLD);
  expect(after).not.toContain(OLD);
  expect(after).toContain("session_state");
  expect(after).toContain("- read μεγάλο.txt");
  // What the model had already read is the beginning of the last request: nobody made it shorter a second time.
  const [shorter, longer] = server.player.requests.slice(-2).map(({ request }) => request.messages);
  expect(shorter?.length).toBeGreaterThan(1);
  expect(longer?.slice(0, shorter?.length)).toEqual(shorter);
}, 180_000);

it("a session whose run has ended begins its next run with a short conversation, and an unknown one has none", async () => {
  longFile();
  await shop.modelSays([read("μεγάλο.txt", "c1"), says(text("Το διάβασα."))]);
  const first = await post<Begun>("/runs", { goal: "Διάβασε το αρχείο", mode: "accept_edits" });
  await ended(first.data.run_id);
  const { session_id } = first.data;
  const asked = await post(`/sessions/${session_id}/compact`);
  expect(asked).toMatchObject({ status: 202, data: { run_id: null } });

  const server = await shop.modelSays([says(text("Συνεχίζω."))]);
  const next = await post<Begun>(`/sessions/${session_id}/messages`, { text: "Συνέχισε" });
  await ended(next.data.run_id);
  const [only = ""] = server.player.requests.map((one) => JSON.stringify(one));
  expect(only).toContain("session_state");
  expect(only).toContain("Συνέχισε");
  expect(only).not.toContain(OLD);
  expect(await post("/sessions/session-nobody/compact")).toMatchObject({ status: 404 });
}, 180_000);

it("a conversation with nothing to leave out goes on as it is", async () => {
  const server = await shop.modelSays([bash("sleep 4"), says(text("Έτοιμο."))]);
  const begun = await post<Begun>("/runs", { goal: "Περίμενε", mode: "accept_edits" });
  await expect.poll(() => server.player.requests.length).toBe(1);
  expect((await post(`/sessions/${begun.data.session_id}/compact`)).status).toBe(202);
  await ended(begun.data.run_id);
  expect(JSON.stringify(server.player.requests.at(-1))).not.toContain("session_state");
}, 180_000);
