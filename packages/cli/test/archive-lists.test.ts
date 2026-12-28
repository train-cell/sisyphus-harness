/**
 * What `sessions archive` takes out of one list is out of all of them: the command, `/sessions` in the terminal, the page of this computer and
 * a paired phone answer with the same conversations (plan M1.9, H12). And it is out only as long as nothing happens there: a task that begins
 * in it later, or a question that waits, brings it back into every list. Real program, kernel, server and certificate; the model is played.
 */
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { Phone, typeWords } from "../../bff/test/support/home.ts";
import { dataOf } from "../../bff/test/support/web.ts";
import { args, call, calls, closeReplays, says, text } from "../../runtime/test/support/replay.ts";
import type { Conversations } from "../src/show/standing.ts";
import { type PageInside, pageInside } from "./support/page-inside.ts";
import { bash, Workshop } from "./support/workshop.ts";
import { Opened } from "./tui/support/desk.ts";

let shop: Workshop;
let page: PageInside;
let phone: Phone;
beforeAll(async () => {
  shop = await Workshop.open();
  await shop.scene([says(text("Έτοιμο."))]);
  page = await pageInside(shop);
  const offer = dataOf<{ words: string }>(await page.owner.post("/devices/pair", {}));
  const paired = await typeWords(page.server, page.certificate, offer.words, "archive-phone");
  phone = new Phone(page.server, page.certificate, paired);
}, 120_000);
afterEach(closeReplays);
afterAll(async () => {
  await page.close();
  await shop.close();
});

type Listed = { readonly sessions: readonly { readonly session_id: string }[] };
const idsOf = ({ sessions }: Listed) => sessions.map(({ session_id }) => session_id);

/** Whether each of the four lists has the conversation. */
async function listsWith(session_id: string): Promise<Record<string, boolean>> {
  const command = (await shop.cli(["sessions", "--json", "--limit", "500"])).json();
  const terminal = new Opened(shop, {});
  await terminal.desk.open(undefined);
  await terminal.desk.submit("/sessions --limit 500");
  const [shown] = terminal.of("page");
  await terminal.desk.close(5_000);
  await terminal.kernel.close();
  return {
    command: idsOf(command as Conversations).includes(session_id),
    terminal: shown?.text.includes(session_id.slice(0, 20)) ?? false,
    page: idsOf(await page.owner.read<Listed>("/sessions?limit=200")).includes(session_id),
    phone: idsOf(await phone.read<Listed>("/sessions?limit=200")).includes(session_id),
  };
}
const everywhere = (is: boolean) => ({ command: is, terminal: is, page: is, phone: is });

/** A new conversation with one task that has ended. */
async function talked(goal: string): Promise<string> {
  await shop.modelSays([says(text("Ναι."))]);
  const done = await shop.cli(["run", goal, "--json"]);
  expect(done.exit, done.err).toBe(0);
  const { run_id } = done.json() as { run_id: string };
  return (await shop.at.system.call("run.get", { run_id })).session_id;
}
const archive = async (session_id: string, ...more: string[]) => {
  const done = await shop.cli(["sessions", "archive", session_id, ...more]);
  expect(done.exit, done.err).toBe(0);
};

describe("a conversation that was taken out of the lists", () => {
  it("is out of all of them, and --back brings it into all of them", async () => {
    const session_id = await talked("Μία που φεύγει;");
    expect(await listsWith(session_id)).toEqual(everywhere(true));
    await archive(session_id);
    expect(await listsWith(session_id)).toEqual(everywhere(false));
    await archive(session_id, "--back");
    expect(await listsWith(session_id)).toEqual(everywhere(true));
  }, 60_000);

  it("comes back by itself when a task begins in it, and its question is in every list", async () => {
    const session_id = await talked("Μία που ξαναρχίζει;");
    await archive(session_id);
    await shop.modelSays([bash("touch zeta"), says(text("Έγινε."))]);
    const going = shop.cli(["run", "Φτιάξε το zeta", "--session", session_id, "--wait-minutes=5"]);
    const code = await shop.questionCode();
    expect(await listsWith(session_id)).toEqual(everywhere(true));
    expect((await shop.cli(["deny", code])).exit).toBe(0);
    await going;
    // Nobody has taken it out again, so it stays when the task has ended.
    expect(await listsWith(session_id)).toEqual(everywhere(true));
    const { sessions } = (
      await shop.cli(["sessions", "--archived", "--json"])
    ).json() as Conversations;
    expect(idsOf({ sessions })).not.toContain(session_id);
    // What the person says once more counts from then on.
    await archive(session_id);
    expect(await listsWith(session_id)).toEqual(everywhere(false));
  }, 60_000);

  it("comes back when the task that worked in it all the while has a question", async () => {
    const thought = Promise.withResolvers<void>();
    const first = [text("Λοιπόν.", 1), call("c1", "bash"), args({ command: "touch eta" })];
    await shop.modelSays([calls(...first), says(text("Έγινε."))], { sleep: () => thought.promise });
    const going = shop.cli(["run", "Σκέψου πολύ;", "--wait-minutes", "5"]);
    let session_id = "";
    await expect
      .poll(async () => {
        const { runs } = await shop.at.system.call("run.list", { open: true, limit: 1 });
        session_id = runs[0]?.goal === "Σκέψου πολύ;" ? runs[0].session_id : "";
        return session_id;
      })
      .not.toBe("");
    await archive(session_id);
    expect(await listsWith(session_id)).toEqual(everywhere(false));
    thought.resolve();
    const code = await shop.questionCode();
    expect(await listsWith(session_id)).toEqual(everywhere(true));
    expect((await shop.cli(["deny", code])).exit).toBe(0);
    await going;
    // Its question is answered, and nothing new has begun there.
    expect(await listsWith(session_id)).toEqual(everywhere(false));
  }, 60_000);

  it("comes back also when more runs followed than the kernel names at once", async () => {
    const [stays, returns] = [await talked("Μία που μένει έξω;"), await talked("Μία παλιά;")];
    await archive(stays);
    await archive(returns);
    const { system } = shop.at;
    const [newest] = (await system.call("run.list", { session_id: returns, limit: 1 })).runs;
    const { contract } = await system.call("run.get", { run_id: newest?.run_id ?? "" });
    /** A run that was begun and stopped, as it stands in the record. */
    const ended = async (session_id: string, run_id: string) => {
      const command_id = `end-${run_id}`;
      await system.call("run.submit", {
        contract: { ...contract, session_id, run_id, goal: "Άλλη;" },
        command_id: run_id,
      });
      await system.call("run.cancel", { run_id, command_id });
    };
    await ended(returns, "run-after-the-archive");
    const other = await talked("Μία με πολλές εργασίες;");
    for (let n = 0; n < 500; n += 1) await ended(other, `run-many-${n}`);
    const ids = idsOf((await shop.cli(["sessions", "--json", "--limit=500"])).json() as Listed);
    expect(ids).toContain(returns);
    expect(ids).not.toContain(stays);
  }, 120_000);
});
