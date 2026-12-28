/**
 * An editor that is broken or means harm, against the real program: what it sends too much of, what it does not read, and where it stops. The
 * program ends, or goes on for everybody else, and no run stays behind. stands in: the replay server, for a real model, which would cost money.
 */
import { once } from "node:events";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { closeReplays, says, text } from "../../../runtime/test/support/replay.ts";
import { sleepers } from "../support/sleepers.ts";
import { bash } from "../support/workshop.ts";
import { Editor, until } from "./support/editor.ts";
import { Editors, refusal } from "./support/place.ts";

let at: Editors;
const DONE = says(text("Εντάξει."));
/** Nobody else on this computer sleeps so long. */
const NAP = "87.31";

beforeAll(async () => {
  at = await Editors.open([DONE]);
});
afterEach(async () => {
  await at.close();
  expect(sleepers(NAP)).toEqual([]);
});
afterAll(async () => {
  await closeReplays();
  await at.shop.close();
});
const newest = async (sessionId: string) => (await at.runsOf(sessionId))[0];

describe("an editor that is broken", () => {
  it("sends a message without an end: the program says why it ends, and its run with it", async () => {
    await at.shop.modelSays([bash(`sleep ${NAP}`), DONE]);
    const mine = new Editor({ env: at.shop.env, cwd: at.shop.root });
    await mine.starts();
    const sessionId = await mine.opens(at.shop.root);
    const over = mine.says(sessionId, "Δούλεψε").catch(() => "gone");
    await until("the command", () => sleepers(NAP).length > 0);
    // As an editor would that puts a very large file into the prompt. It never comes to its end.
    mine.child.stdin.write(
      `{"jsonrpc":"2.0","id":9,"method":"session/prompt","params":"${"x".repeat(18 << 20)}`,
    );
    expect(await mine.gone).toBe(2);
    expect(await over).toBe("gone");
    expect(mine.notes).toContain("more than 16 MB");
    // The log of an editor is a file that others can read, so nothing of the person stands in it.
    expect(mine.notes).not.toMatch(/Δούλεψε|xxx/);
    expect(await newest(sessionId)).toMatchObject({ state: "cancelled" });
  });

  it("closes in the middle of a message: what it has not said whole is not done", async () => {
    await at.shop.modelSays([DONE]);
    const mine = await at.one();
    const sessionId = await mine.opens(at.shop.root);
    const params = { sessionId, prompt: [{ type: "text", text: "ένα" }] };
    const line = JSON.stringify({ jsonrpc: "2.0", id: 9, method: "session/prompt", params });
    mine.child.stdin.write(line.slice(0, -2));
    expect(await mine.closes()).toBe(0);
    expect(await at.runsOf(sessionId)).toEqual([]);
  });

  it("sends thousands of messages at once: each has its answer, and a prompt works after them", async () => {
    await at.shop.modelSays([DONE]);
    const mine = await at.one();
    const sessionId = await mine.opens(at.shop.root);
    const many = Array.from({ length: 5_000 }, (_, at) =>
      at % 2 === 0
        ? refusal(mine.request("session/prompt", { sessionId: `session-${at}`, prompt: [] }))
        : refusal(mine.request("no/such_thing", {})),
    );
    for (let one = 0; one < 2_000; one += 1) mine.cancels(sessionId);
    const codes = new Set((await Promise.all(many)).map(({ code }) => code));
    expect([...codes].toSorted((a, b) => a - b)).toEqual([-32601, -32002]);
    expect(await mine.says(sessionId, "Συνέχισε")).toBe("end_turn");
  });

  it("reads nothing any more and closes: its run ends, and the program does not wait for ever", async () => {
    await at.shop.modelSays([bash(`sleep ${NAP}`), DONE]);
    const mine = await at.one();
    const sessionId = await mine.opens(at.shop.root);
    const exit = once(mine.child, "exit");
    void mine.says(sessionId, "Δούλεψε").catch(() => "gone");
    await until("the command", () => sleepers(NAP).length > 0);
    mine.child.stdout.pause();
    // Their answers are far more than what lies between two programs, so the rest of them stays unwritten.
    const asked = Array.from({ length: 5_000 }, (_, at) =>
      JSON.stringify({ jsonrpc: "2.0", id: 10_000 + at, method: "no/such_thing", params: {} }),
    );
    mine.child.stdin.end(`${asked.join("\n")}\n`);
    expect((await exit)[0]).toBe(0);
    mine.child.stdout.resume();
    expect(await newest(sessionId)).toMatchObject({ state: "cancelled" });
  });
});
