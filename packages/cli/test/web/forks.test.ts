/**
 * The fork from a turn over the real page (plan H13 "fork"): what it lacks is read from the record and from the project, the files of the
 * turn come along in a copy, and the project itself is not changed. The page, the kernel, the runs and the copy are real.
 * stands in: the replay server, for a real model, which would cost money.
 */
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ForkedFiles, Look } from "@harness/bff";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { says, text } from "../../../runtime/test/support/replay.ts";
import { chosenStyle, keepStyle } from "../../src/work/style.ts";
import { signedIn, startPage, stopPages } from "../support/web-page.ts";
import { bash, Workshop, writes } from "../support/workshop.ts";

let shop: Workshop;
let ask: Awaited<ReturnType<typeof signedIn>>;
beforeAll(async () => {
  shop = await Workshop.open();
  await shop.scene([says(text("Έτοιμο."))]);
  ask = await signedIn(await startPage(shop));
}, 120_000);
afterAll(async () => {
  await stopPages();
  await shop.close();
});

let session = "";
/** Two files in two turns. After the first turn one of them is there. */
async function twoTurns(...words: string[]): Promise<void> {
  await shop.scene([
    writes("β.txt", "δύο\n"),
    writes("γ.txt", "τρία\n", "c2"),
    says(text("Έγραψα δύο αρχεία.")),
  ]);
  const said = await shop.cli(["run", "Γράψε", "-m", "accept-edits", "--json", ...words]);
  expect(said.exit, said.err).toBe(0);
  const [run] = (await shop.at.system.call("run.list", { limit: 1 })).runs;
  session = run?.session_id ?? "";
}
async function said<T>(path: string, init?: Parameters<typeof ask>[1]) {
  const response = await ask(`/api/v1${path}`, init);
  return { status: response.status, ...((await response.json()) as { data: T }) };
}
const look = async (turn: number) =>
  (await said<Look>(`/sessions/${session}/fork?turn=${turn}`)).data;
const fork = <T>(command_id: string, turn: number, files: boolean) =>
  said<T>(`/sessions/${session}/fork`, { method: "POST", body: { command_id, turn, files } });

describe("a fork from the page", () => {
  beforeEach(() => twoTurns());

  it("says what the words alone lack and what the files bring back, and changes nothing by looking", async () => {
    const { words, files, pins } = await look(1);
    expect(words).toEqual({ is_partial: true, gaps: [{ code: "files_moved", was: 1, now: 2 }] });
    expect(files).toEqual({ is_partial: false, gaps: [], back: 1, left: [] });
    expect(pins).toMatchObject({
      commit: shop.git("rev-parse", "HEAD").trim(),
      changed: 1,
      model: "replay/replay-model",
      tools: expect.arrayContaining(["read", "write"]),
    });
    expect(pins.parts?.every(({ sha256 }) => /^[0-9a-f]{64}$/.test(sha256 ?? ""))).toBe(true);
    // The last turn is how things stand now.
    expect((await look(3)).words).toEqual({ is_partial: false, gaps: [] });
    const { sessions } = await shop.at.system.call("ledger.session_list", { limit: 500 });
    expect(sessions.filter(({ parent_session_id }) => parent_session_id !== null)).toEqual([]);
  });

  it("brings the files of the turn into a copy, and leaves the project as it is", async () => {
    const { status, data } = await fork<ForkedFiles>("cmd-forks-copy", 1, true);
    expect(status).toBe(201);
    expect(data).toMatchObject({ is_partial: false, gaps: [], copy: { left: [] } });
    const { folder } = data.copy;
    expect(readFileSync(join(folder, "β.txt"), "utf8")).toBe("δύο\n");
    expect(existsSync(join(folder, "γ.txt"))).toBe(false);
    expect(existsSync(shop.inProject("γ.txt"))).toBe(true);
    const made = await shop.at.system.call("ledger.session_get", { session_id: data.session_id });
    expect(made.parent_session_id).toBe(session);
  });

  it("names what stays behind: a commit that moved, a file of a person, and one that they changed again", async () => {
    const before = shop.git("rev-parse", "HEAD").trim();
    writeFileSync(shop.inProject("a.txt"), "άλλο\n");
    shop.git("commit", "--quiet", "-am", "next");
    const after = shop.git("rev-parse", "HEAD").trim();
    writeFileSync(shop.inProject("δικό μου.txt"), "σημείωση\n");
    writeFileSync(shop.inProject("γ.txt"), "αλλαγμένο από άνθρωπο\n");

    const { words, files } = await look(1);
    expect(words.gaps).toEqual([{ code: "base_moved", was: before, now: after, copied: false }]);
    expect(files).toMatchObject({
      is_partial: true,
      back: 0,
      left: [{ path: "γ.txt", why: expect.any(String) }],
      gaps: [
        { code: "base_moved", was: before, now: after, copied: true },
        { code: "others_changed", paths: ["δικό μου.txt"] },
      ],
    });
  });

  it("takes no files out of a project in which a run is open, and makes nothing", async () => {
    await shop.modelSays([bash("touch hold", "c1"), says(text("Εντάξει."))]);
    const words = ["-m", "accept-edits", "--wait-minutes", "5"];
    const going = shop.cli(["run", "Άφησε ένα σημάδι", ...words]);
    const code = await shop.questionCode();
    const before = shop.git("worktree", "list");
    const refused = await fork("cmd-forks-busy", 1, true);
    expect(refused).toMatchObject({
      ...{ status: 409, error: { code: "ERR_IN_USE" } },
    });
    expect(shop.git("worktree", "list")).toBe(before);
    expect((await shop.cli(["approve", code, "--yes"])).exit).toBe(0);
    expect((await going).exit).toBe(0);
    expect((await fork("cmd-forks-free", 1, true)).status).toBe(201);
  });

  it("has the words and says that the folder is gone, when the project is not there any more", async () => {
    const { root } = shop;
    renameSync(root, `${root} away`);
    const { words, files } = await look(1);
    expect([words.gaps, files]).toEqual([[{ code: "folder_gone", root }], null]);
    const refused = await fork("cmd-forks-gone", 1, true);
    expect(refused.status).toBe(400);
    expect((await shop.cli(["goal", "Όλα πράσινα", "--session", session])).exit).toBe(0);
    await keepStyle(shop.at.home, session, "teaching");
    const made = await fork<{ session_id: string }>("cmd-forks-words", 1, false);
    expect([made.status, made.data]).toMatchObject([201, { is_partial: true, gaps: words.gaps }]);
    // The style and the goal of the conversation go along to the copy, as they do with the command.
    expect(await chosenStyle(shop.at.home, made.data.session_id)).toEqual({
      name: "teaching",
      isOwn: true,
    });
    const goal = await shop.cli(["goal", "--session", made.data.session_id]);
    expect(goal.out).toContain("Όλα πράσινα");
  });
});

it("says that nothing is brought back when the run was told to keep no copies of the files", async () => {
  await twoTurns("--no-snapshots");
  const { files } = await look(1);
  expect(files).toMatchObject({ is_partial: true, back: 0 });
  expect(files?.gaps).toContainEqual({ code: "files_not_kept" });
  const { data } = await fork<ForkedFiles>("cmd-forks-none", 1, true);
  expect(data.gaps).toContainEqual({ code: "files_not_kept" });
});
