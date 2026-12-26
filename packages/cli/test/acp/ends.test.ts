/**
 * How a run ends that an editor began: the person cancels it, closes the editor, or something kills one of the two programs. Each kill is a real
 * one. Whatever happens, no program is left, the run has its end in the record, and the conversation goes on. stands in: the replay server, for
 * a real model, which would cost money.
 */
import { spawn } from "node:child_process";
import { existsSync, rmSync } from "node:fs";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { closeReplays, says, text } from "../../../runtime/test/support/replay.ts";
import { sleepers } from "../support/sleepers.ts";
import { bash, type Workshop } from "../support/workshop.ts";
import { type Editor, until } from "./support/editor.ts";
import { Editors } from "./support/place.ts";

let at: Editors;
let shop: Workshop;
const DONE = says(text("Εντάξει."));
/** Nobody else on this computer sleeps so long. */
const NAP = "87.26";
const WORKS = bash(`touch made && sleep ${NAP}`);

beforeAll(async () => {
  at = await Editors.open([DONE]);
  shop = at.shop;
});
beforeEach(() => rmSync(shop.inProject("made"), { force: true }));
afterEach(async () => {
  await at.close();
  expect(sleepers(NAP)).toEqual([]);
});
afterAll(async () => {
  await closeReplays();
  await shop.close();
});

const newest = async (sessionId: string) =>
  (await at.runsOf(sessionId))[0] ?? expect.fail("there is no run");
/** The command works, after the yes of the person at a terminal. */
async function works(): Promise<void> {
  expect((await shop.cli(["approve", await shop.questionCode(), "--yes"])).exit).toBe(0);
  await until("the command", () => existsSync(shop.inProject("made")) && sleepers(NAP).length > 0);
}
const alive = (pid: number): boolean => {
  try {
    return process.kill(pid, 0);
  } catch {
    // intentionally ignored: there is no such program, and that is the answer
    return false;
  }
};
/** The conversation is all there in a new server, and its next prompt works. */
async function goesOn(sessionId: string, first: string): Promise<Editor> {
  const server = await shop.modelSays([DONE]);
  const next = await at.one();
  await next.loads(sessionId, shop.root);
  expect(next.text("user_message_chunk")).toContain(first);
  expect(await next.says(sessionId, "Συνέχισε")).toBe("end_turn");
  expect(JSON.stringify(server.player.requests[0]?.request.messages)).toContain(first);
  expect(await newest(sessionId)).toMatchObject({ state: "succeeded" });
  return next;
}

describe("the person cancels", () => {
  it("while the model thinks", async () => {
    let asked = 0;
    await shop.scene([says(text("Αργώ", 30_000))], {
      // stands in: the time that a real model takes. It ends when whoever asked has gone.
      sleep: (ms, signal) =>
        new Promise((done) => {
          asked += 1;
          const timer = setTimeout(done, ms);
          signal?.addEventListener("abort", () => {
            clearTimeout(timer);
            done();
          });
        }),
    });
    const mine = await at.one();
    const sessionId = await mine.opens(shop.root);
    const over = mine.says(sessionId, "Σκέψου");
    await until("the question to the model", () => asked > 0);
    mine.cancels(sessionId);
    expect(await over).toBe("cancelled");
    expect(await newest(sessionId)).toMatchObject({ state: "cancelled" });
    await shop.scene([DONE]);
  });

  it("while a question waits, and then nothing asks any more", async () => {
    await shop.modelSays([WORKS, DONE]);
    const mine = await at.one();
    const sessionId = await mine.opens(shop.root);
    const over = mine.says(sessionId, "Δούλεψε");
    await until("the question", () => mine.asked.length > 0);
    mine.cancels(sessionId);
    expect(await over).toBe("cancelled");
    expect(mine.takenBack).toHaveLength(1);
    expect((await shop.at.owner.call("trust.approval_list", {})).questions).toEqual([]);
    expect(await newest(sessionId)).toMatchObject({ state: "cancelled" });
  });

  it("while a command works, and the next prompt of the same conversation works", async () => {
    await shop.modelSays([WORKS, DONE]);
    const mine = await at.one();
    const sessionId = await mine.opens(shop.root);
    const over = mine.says(sessionId, "Δούλεψε");
    await works();
    // One conversation, one prompt at a time.
    await expect(mine.says(sessionId, "Και αυτό")).rejects.toMatchObject({ code: -32602 });
    mine.cancels(sessionId);
    expect(await over).toBe("cancelled");
    expect(sleepers(NAP)).toEqual([]);
    const ends = mine.updates.filter(({ status }) => status === "failed");
    expect(ends.length).toBeGreaterThan(0);
    await shop.modelSays([DONE]);
    expect(await mine.says(sessionId, "Συνέχισε")).toBe("end_turn");
  });
});

describe("the connection ends", () => {
  it("when the editor closes, the run is cancelled as with Ctrl-C and the program ends", async () => {
    await shop.modelSays([WORKS, DONE]);
    const mine = await at.one();
    const sessionId = await mine.opens(shop.root);
    const over = mine.says(sessionId, "Δούλεψε στα ελληνικά").catch(() => "gone");
    await works();
    expect(await mine.closes()).toBe(0);
    await over;
    expect(sleepers(NAP)).toEqual([]);
    expect(await newest(sessionId)).toMatchObject({ state: "cancelled" });
    await goesOn(sessionId, "Δούλεψε στα ελληνικά");
  });

  it("SIGTERM is a Ctrl-C too", async () => {
    await shop.modelSays([WORKS, DONE]);
    const mine = await at.one();
    const sessionId = await mine.opens(shop.root);
    const over = mine.says(sessionId, "Δούλεψε").catch(() => "gone");
    await works();
    mine.child.kill("SIGTERM");
    expect(await mine.gone).toBe(130);
    await over;
    expect(sleepers(NAP)).toEqual([]);
    expect(await newest(sessionId)).toMatchObject({ state: "cancelled" });
  });

  it("after a SIGKILL of the server the kernel ends the run, and its conversation goes on", async () => {
    await shop.modelSays([WORKS, DONE]);
    const mine = await at.one();
    const sessionId = await mine.opens(shop.root);
    const over = mine.says(sessionId, "Δούλεψε μέχρι τέλους").catch(() => "gone");
    await works();
    mine.child.kill("SIGKILL");
    expect(await mine.gone).toBe("SIGKILL");
    await over;
    // At once: the kernel does not know yet that nobody works on the run any more.
    await goesOn(sessionId, "Δούλεψε μέχρι τέλους");
    expect(sleepers(NAP)).toEqual([]);
    const [, lost] = await at.runsOf(sessionId);
    expect(lost).toMatchObject({ state: "failed" });
  });

  it("after a SIGKILL of the editor its server ends the run and goes too", async () => {
    await shop.modelSays([WORKS, DONE]);
    const program = join(import.meta.dirname, "support/editor-program.ts");
    const { PATH = "", TMPDIR = "" } = process.env;
    const words = [program, shop.root, JSON.stringify(shop.env), "Δούλεψε για μένα"];
    const killed = spawn(process.execPath, words, {
      ...{ env: { PATH, TMPDIR }, stdio: ["ignore", "pipe", "inherit"] },
    });
    let said = "";
    killed.stdout.setEncoding("utf8").on("data", (piece: string) => {
      said += piece;
    });
    const gone = new Promise((done) => killed.once("close", done));
    const { sessionId, server } = JSON.parse(
      await until("the conversation", () => said.endsWith("\n") && said),
    ) as { sessionId: string; server: number };
    await works();
    killed.kill("SIGKILL");
    await gone;
    await until("the end of the server", () => !alive(server));
    expect(sleepers(NAP)).toEqual([]);
    expect(await newest(sessionId)).toMatchObject({ state: "cancelled" });
    await goesOn(sessionId, "Δούλεψε για μένα");
  });
});
