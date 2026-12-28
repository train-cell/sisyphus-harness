/**
 * A question of the model in a conversation: the desk, the run, the kernel and the line of messages are the real ones (plan §7.6). stands in: the
 * replay server, for a real model, which would cost money.
 */
import { afterAll, afterEach, beforeAll, expect, it, vi } from "vitest";
import {
  args,
  call,
  calls,
  closeReplays,
  says,
  text,
} from "../../../runtime/test/support/replay.ts";
import { Workshop } from "../support/workshop.ts";
import { Opened } from "./support/desk.ts";

let shop: Workshop;
const open: Opened[] = [];
beforeAll(async () => {
  shop = await Workshop.open();
  await shop.scene([says(text("Έτοιμο."))]);
  expect((await shop.cli(["flags", "set", "tools.ask", "on"])).exit).toBe(0);
});
afterEach(async () => {
  for (const { desk, kernel } of open.splice(0)) {
    await desk.close(5_000);
    await kernel.close();
  }
  await closeReplays();
});
afterAll(() => shop.close());

const WHICH = { question: "Ποια βάση;", choices: ["/quit", "PostgreSQL"] };
async function asked() {
  const server = await shop.scene([calls(call("a1", "ask"), args(WHICH)), says(text("Εντάξει."))]);
  const at = new Opened(shop);
  open.push(at);
  await at.desk.open();
  const running = at.desk.submit("Διάλεξε βάση");
  await expect.poll(() => at.view.asks, { timeout: 30_000 }).toEqual(WHICH);
  const heard = () => (server.player.requests[1]?.request.messages ?? []).at(-1)?.text;
  return { at, running, heard };
}

it("goes to the run in the words of its choice, also when these look like a command, and the person is called once", async () => {
  const { at, running, heard } = await asked();
  expect(at.signs.filter(([turn]) => turn === "waiting")).toHaveLength(1);
  await at.desk.answerAsked("/quit");
  await running;
  expect(heard()).toContain("/quit");
  expect([at.isLeft, at.view.asks]).toEqual([false, null]);
  expect(at.lines.at(-1)).toBe("receipt: succeeded");
});

it("that is answered after the task has ended begins no task and leaves nothing that waits", async () => {
  const { at, running } = await asked();
  await at.desk.answerAsked("PostgreSQL");
  await running;
  const tasks = at.of("receipt").length;
  for (const late of ["PostgreSQL", null]) {
    expect(await at.desk.answerAsked(late)).toBe(true);
    expect(at.view.waiting).toEqual([]);
  }
  expect(at.lines.at(-1)).toContain("could read your answer");
  expect([at.desk.task, at.of("receipt").length]).toEqual([null, tasks]);
  const { runs } = await shop.at.system.call("run.list", {
    session_id: at.desk.sessionId ?? "",
    limit: 10,
  });
  expect(runs).toHaveLength(1);
});

it("that is answered in the moment in which the task ends leaves nothing that waits either", async () => {
  const { at, running } = await asked();
  const run_id = at.view.runId ?? "";
  await shop.at.owner.call("run.cancel", { command_id: "cancel-of-the-test", run_id });
  expect(await at.desk.answerAsked("PostgreSQL")).toBe(true);
  await running;
  const { runs } = await shop.at.system.call("run.list", {
    session_id: at.desk.sessionId ?? "",
    limit: 10,
  });
  expect([runs.length, at.view.waiting]).toEqual([1, []]);
});

it("without an answer lets the run go on, which hears that it gets none", async () => {
  const { at, running, heard } = await asked();
  await at.desk.answerAsked(null);
  await running;
  expect(heard()).toContain("I give no answer to this question");
  expect(at.lines.at(-1)).toBe("receipt: succeeded");
});

it("in a record that is read again calls nobody, and is answered from there while it is open", async () => {
  const server = await shop.scene([calls(call("a1", "ask"), args(WHICH)), says(text("Εντάξει."))]);
  const began = await shop.cli(["run", "Διάλεξε βάση", "--detach", "--json"]);
  const { run_id } = began.json() as { run_id: string };
  const at = new Opened(shop);
  open.push(at);
  await at.desk.open();
  // The question has stood there for a while when somebody looks.
  // stands in: the clock of the computer, which a test cannot wait for.
  vi.spyOn(Date, "now").mockImplementation(
    () => performance.timeOrigin + performance.now() + 120_000,
  );
  try {
    const watching = at.desk.submit(`/watch ${run_id}`);
    await expect.poll(() => at.view.asks, { timeout: 30_000 }).toEqual(WHICH);
    expect(at.signs.filter(([turn]) => turn === "waiting")).toEqual([]);
    await at.desk.answerAsked("PostgreSQL");
    await watching;
  } finally {
    vi.restoreAllMocks();
  }
  const [, second] = server.player.requests;
  expect(second?.request.messages.at(-1)?.text).toContain("PostgreSQL");
});

it("is over when the task is stopped", async () => {
  const { at, running } = await asked();
  expect(at.desk.stop()).toBe("stops");
  await running;
  expect(at.view.asks).toBeNull();
});
