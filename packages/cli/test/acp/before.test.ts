/**
 * What an editor does with the conversations of before (plan H9): it lists them, shows one whole, however long it is, goes on with it in the
 * folder and in the mode of now. The program, its pipes, the kernel and the project are the real ones. stands in: the replay server, for a real
 * model, which would cost money.
 */
import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { closeReplays, says, text } from "../../../runtime/test/support/replay.ts";
import { type Workshop, writes } from "../support/workshop.ts";
import { Editors, refusal } from "./support/place.ts";

let at: Editors;
let shop: Workshop;
const DONE = says(text("Εντάξει."));
const BELOW = "κώδικας του μήνα";

beforeAll(async () => {
  at = await Editors.open([DONE]);
  shop = at.shop;
});
afterEach(() => at.close());
afterAll(async () => {
  await closeReplays();
  await shop.close();
});

/** The contract of the newest run of a conversation. */
async function lastOf(sessionId: string) {
  const [run] = await at.runsOf(sessionId);
  return (await shop.at.system.call("run.get", { run_id: run?.run_id ?? "" })).contract;
}
interface Listed {
  readonly sessions: readonly {
    readonly sessionId: string;
    readonly cwd: string;
    readonly updatedAt: string;
  }[];
  readonly nextCursor?: string;
}

describe("the mode", () => {
  it("is the one of the server, also for a conversation that another one began with more", async () => {
    await shop.scene([DONE, DONE]);
    const wide = await at.one("--mode", "accept-edits");
    const sessionId = await wide.opens(shop.root);
    await wide.says(sessionId, "Γράψε κάτι");
    expect((await lastOf(sessionId)).mode).toBe("accept_edits");
    await wide.closes();

    const usual = await at.one();
    await usual.loads(sessionId, shop.root);
    await usual.says(sessionId, "Συνέχισε");
    expect((await lastOf(sessionId)).mode).toBe("ask");
  });

  it("that the editor chooses holds for the next prompt, and none is wider than the one of the person", async () => {
    await shop.scene([DONE, DONE]);
    const mine = await at.one("--mode", "accept-edits");
    const sessionId = await mine.opens(shop.root);
    const sets = (modeId: string) => mine.request("session/set_mode", { sessionId, modeId });
    await sets("plan");
    await mine.says(sessionId, "Σχεδίασε");
    expect(await lastOf(sessionId)).toMatchObject({ mode: "plan", editable_scope: [] });
    await sets("accept-edits");
    await mine.says(sessionId, "Κάν' το");
    expect(await lastOf(sessionId)).toMatchObject({ mode: "accept_edits", editable_scope: ["."] });
    const usual = await at.one();
    await usual.loads(sessionId, shop.root);
    const wider = usual.request("session/set_mode", { sessionId, modeId: "accept-edits" });
    expect(await refusal(wider)).toMatchObject({ code: -32602 });
  });

  it.each([
    ["accept-edits", ["accept-edits", "ask", "plan"]],
    ["worktree", ["worktree", "ask", "plan"]],
    ["ask", ["ask", "plan"]],
    ["plan", ["plan"]],
  ])(
    "a server that the person has started with %s offers that one and what does less",
    async (mode, offered) => {
      const mine = await at.one("--mode", mode);
      const { modes, sessionId } = await mine.request("session/new", {
        ...{ cwd: shop.root, mcpServers: [] },
      });
      const { currentModeId, availableModes } = modes as {
        readonly currentModeId: string;
        readonly availableModes: readonly { readonly id: string }[];
      };
      expect([currentModeId, availableModes.map(({ id }) => id)]).toEqual([mode, offered]);
      for (const modeId of ["accept-edits", "worktree", "ask"].filter(
        (one) => !offered.includes(one),
      ))
        expect(
          await refusal(mine.request("session/set_mode", { sessionId, modeId })),
        ).toMatchObject({
          code: -32602,
        });
    },
  );
});

describe("the folder", () => {
  it("in which a conversation is opened again is all that it changes from then on", async () => {
    await shop.scene([DONE]);
    mkdirSync(join(shop.root, BELOW));
    const mine = await at.one("--mode", "accept-edits");
    const sessionId = await mine.opens(shop.root);
    await mine.says(sessionId, "Πες εντάξει");
    expect((await lastOf(sessionId)).editable_scope).toEqual(["."]);
    await mine.loads(sessionId, join(shop.root, BELOW));
    await shop.modelSays([writes("έξω.txt", "όχι\n"), DONE, DONE]);
    await mine.says(sessionId, "Γράψε έξω");
    expect((await lastOf(sessionId)).editable_scope).toEqual([BELOW]);
    expect(mine.updates.filter(({ status }) => status === "failed")).toHaveLength(1);
    // In the project itself it gets nothing back that it did not have.
    await mine.loads(sessionId, shop.root);
    await mine.says(sessionId, "Και τώρα;");
    expect((await lastOf(sessionId)).editable_scope).toEqual([BELOW]);
  });
});

describe("the list", () => {
  it("has what an editor began in this project, with its first words and its folder, and nothing else", async () => {
    const root = await other();
    await shop.scene([DONE, DONE, DONE, DONE]);
    const below = join(shop.root, BELOW);
    mkdirSync(below);
    await shop.cli(["run", "Από το τερματικό"]);
    const mine = await at.one("--mode", "accept-edits");
    const first = await mine.opens(below);
    await mine.says(first, "Πρώτα αυτό");
    const second = await mine.opens(shop.root);
    await mine.says(second, "Ύστερα εκείνο");
    await mine.says(first, "Κι άλλο");
    // Nobody has said a word in this one.
    await mine.opens(shop.root);
    const { sessions } = (await mine.request("session/list", {})) as unknown as Listed;
    expect(sessions).toEqual([
      { sessionId: second, cwd: shop.root, title: "Ύστερα εκείνο", updatedAt: expect.any(String) },
      { sessionId: first, cwd: below, title: "Πρώτα αυτό", updatedAt: expect.any(String) },
    ]);
    // The one that was begun last is the first. The time is that of the last work, and by it an editor puts them in the order that it likes.
    const [later, earlier] = sessions.map(({ updatedAt }) => Date.parse(updatedAt));
    expect(earlier).toBeGreaterThan(later ?? 0);
    const inFolder = await mine.request("session/list", { cwd: below });
    expect((inFolder as unknown as Listed).sessions.map((one) => one.sessionId)).toEqual([first]);
    expect(await refusal(mine.request("session/list", { cwd: root }))).toMatchObject({
      code: -32602,
    });
    expect(JSON.stringify(mine.lines)).not.toContain("Μυστικό έργο");
    // What stands there can be opened. A folder that is gone is no way to a conversation, and the project still is.
    rmSync(below, { recursive: true });
    const again = (await mine.request("session/list", {})) as unknown as Listed;
    expect(again.sessions[1]).toMatchObject({ sessionId: first, cwd: shop.root });
    await mine.loads(first, again.sessions[1]?.cwd ?? "");
  });

  it("leaves out a conversation that the person has taken out of the lists, and has it again after --back", async () => {
    await shop.scene([DONE]);
    const mine = await at.one();
    const sessionId = await mine.opens(shop.root);
    await mine.says(sessionId, "Αυτή φεύγει");
    const ids = async () =>
      ((await mine.request("session/list", {})) as unknown as Listed).sessions.map(
        (one) => one.sessionId,
      );
    expect(await ids()).toEqual([sessionId]);
    expect((await shop.cli(["sessions", "archive", sessionId])).exit).toBe(0);
    expect(await ids()).toEqual([]);
    expect((await shop.cli(["sessions", "archive", sessionId, "--back"])).exit).toBe(0);
    expect(await ids()).toEqual([sessionId]);
  });

  it("comes page by page, and says when a page is no more", async () => {
    await shop.scene([DONE]);
    const mine = await at.one();
    const model = await mine.opens(shop.root);
    await mine.says(model, "Νούμερο 0");
    const contract = await lastOf(model);
    for (let n = 1; n <= 50; n += 1) {
      const session_id = `session-many-${n}`;
      await shop.at.system.call("ledger.session_create", {
        ...{ session_id, surface: "acp", mode: "ask", model_profile: "x" },
        ...{ project_id: contract.project.project_id, repo_root: shop.root },
        ...{ worktree_path: null, git_branch: null },
      });
      await ended({ ...contract, session_id, run_id: `run-many-${n}`, goal: `Νούμερο ${n}` });
    }
    const page = async (cursor?: string) =>
      (await mine.request(
        "session/list",
        cursor === undefined ? {} : { cursor },
      )) as unknown as Listed;
    const one = await page();
    expect(one.sessions).toHaveLength(50);
    const two = await page(one.nextCursor);
    expect(two).toMatchObject({ sessions: [{ title: "Νούμερο 0" }] });
    expect(two).not.toHaveProperty("nextCursor");
    expect(new Set([...one.sessions, ...two.sessions].map(({ sessionId }) => sessionId)).size).toBe(
      51,
    );
    expect(await refusal(page("session-of-nobody"))).toMatchObject({ code: -32602 });
  }, 120_000);
});

describe("a long conversation", () => {
  it("is shown whole, from its first word, also when it has more runs than the kernel names at once", async () => {
    await shop.scene([DONE]);
    const mine = await at.one();
    const sessionId = await mine.opens(shop.root);
    await mine.says(sessionId, "Λέξη 0");
    const contract = await lastOf(sessionId);
    for (let n = 1; n <= 503; n += 1)
      await ended({ ...contract, run_id: `run-long-${n}`, goal: `Λέξη ${n}` });
    await mine.closes();
    const other = await at.one();
    await other.loads(sessionId, shop.root);
    const words = other.updates
      .filter(({ sessionUpdate }) => sessionUpdate === "user_message_chunk")
      .map(({ content }) => (content as { text: string }).text);
    expect(words).toEqual(Array.from({ length: 504 }, (_, n) => `Λέξη ${n}`));
  }, 300_000);
});

type Contract = Awaited<ReturnType<typeof lastOf>>;
/** A run that was begun and stopped, as it stands in the record. */
async function ended(contract: Contract): Promise<void> {
  const { run_id } = contract;
  await shop.at.system.call("run.submit", { contract, command_id: run_id });
  await shop.at.system.call("run.cancel", { run_id, command_id: `end-${run_id}` });
}

/** Another project of the same person, in which an editor works too. */
async function other(): Promise<string> {
  await shop.scene([DONE]);
  const { root } = shop;
  const editor = await at.one();
  await editor.says(await editor.opens(root), "Μυστικό έργο");
  return root;
}
