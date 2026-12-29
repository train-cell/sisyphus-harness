/**
 * The fork from a turn, as the server gives it (plan H13 "fork"): the look before it, the fork with the words only, which the kernel makes,
 * and the one with the files of the turn. The ledger is real. stands in: the reading of the files of a project, for the program that starts
 * the server; packages/cli/test/web/forks.test.ts has the real one behind the real page.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { ForkedFiles, ForkPlace, Forks } from "../src/fork.ts";
import { NEEDS } from "../src/table.ts";
import type { Look } from "../src/wire.ts";
import { Lab } from "./support/lab.ts";
import { Browser, codeOf, dataOf } from "./support/web.ts";

let lab: Lab;
beforeAll(async () => {
  lab = await Lab.open();
});
afterAll(() => lab.close());

const LOOK: Look = {
  words: { is_partial: true, gaps: [{ code: "files_moved", was: 1, now: 2 }] },
  files: { is_partial: false, gaps: [], back: 1, left: [] },
  pins: { commit: null, changed: 1, model: "replay/replay-model", tools: ["read"], parts: [] },
};

async function sessionWithTurn(): Promise<string> {
  const { session_id } = await lab.at.system.call("ledger.session_create", {
    ...{ surface: "studio", mode: "ask", model_profile: "replay" },
    ...{ project_id: "demo", git_branch: "main" },
  });
  await lab.at.system.call("ledger.save_turn_snapshot", {
    ...{ session_id, turn_index: 0, model_id: "replay", tokenizer_profile_id: "replay" },
    ...{ context_budget: {}, messages_manifest: [], hooks_executed: [], pinned_state: {} },
  });
  return session_id;
}

/** A server with a look that knows the turn 0, and what it was asked to do. */
async function withForks(projects?: ReadonlySet<string>) {
  const made: ForkPlace[] = [];
  // stands in: the program that starts the server. Its own look and its own copies are tested in `packages/cli/test/web/forks.test.ts`.
  const forks: Forks = {
    look: async ({ turn }) => (turn === 0 ? LOOK : null),
    withFiles: async (at): Promise<ForkedFiles> => {
      made.push(at);
      const copy = { folder: "/copy", branch: "copy", left: [] };
      return { session_id: `fork-${made.length}`, is_partial: false, gaps: [], copy };
    },
    carry: async () => undefined,
  };
  const project = { id: "demo", name: "demo", branch: async () => "main" };
  const server = await lab.serve({ ports: { ...lab.ports, project, forks } });
  const browser = await Browser.signIn(server, projects === undefined ? undefined : { projects });
  return { browser, made };
}

describe("the look of a fork from a turn", () => {
  it("is given for a turn that was kept, and refused for one that was not and for one that is no number", async () => {
    const id = await sessionWithTurn();
    const { browser } = await withForks();
    expect(await browser.read<Look>(`/sessions/${id}/fork?turn=0`)).toEqual(LOOK);
    const missing = await browser.get(`/sessions/${id}/fork?turn=9`);
    expect([missing.status, codeOf(missing)]).toEqual([404, "ERR_NOT_FOUND"]);
    const words = await browser.get(`/sessions/${id}/fork?turn=first`);
    expect([words.status, codeOf(words)]).toEqual([400, "ERR_INVALID_REQUEST"]);
  });

  it("and the fork are not found by a session of another project", async () => {
    const id = await sessionWithTurn();
    const { browser, made } = await withForks(new Set(["another"]));
    const look = await browser.get(`/sessions/${id}/fork?turn=0`);
    const body = { command_id: "fork-stranger", turn: 0, files: true };
    const fork = await browser.post(`/sessions/${id}/fork`, body);
    expect([look.status, fork.status, made.length]).toEqual([404, 404, 0]);
  });
});

describe("a fork from a turn", () => {
  it("with the words only is made once for one command, and says what it lacks", async () => {
    const id = await sessionWithTurn();
    const { browser, made } = await withForks();
    const body = { command_id: "fork-words-1", turn: 0 };
    const first = dataOf<{ session_id: string }>(await browser.post(`/sessions/${id}/fork`, body));
    expect(first).toMatchObject({ parent_session_id: id, ...LOOK.words });
    const again = dataOf<{ session_id: string }>(await browser.post(`/sessions/${id}/fork`, body));
    expect(again.session_id).toBe(first.session_id);
    expect(made).toEqual([]);
    const late = await browser.post(`/sessions/${id}/fork`, {
      command_id: "fork-words-9",
      turn: 9,
    });
    expect([late.status, codeOf(late)]).toEqual([404, "ERR_NOT_FOUND"]);
  });

  it("with the files is made once for one command, and only for a true or false", async () => {
    const id = await sessionWithTurn();
    const { browser, made } = await withForks();
    const body = { command_id: "fork-files-1", turn: 0, files: true };
    for (const _ of [1, 2])
      expect(dataOf(await browser.post(`/sessions/${id}/fork`, body))).toMatchObject({
        session_id: "fork-1",
        copy: { folder: "/copy", branch: "copy" },
      });
    expect(made).toEqual([{ session_id: id, turn: 0 }]);
    const words = { command_id: "fork-files-2", turn: 0, files: "yes" };
    const wrong = await browser.post(`/sessions/${id}/fork`, words);
    expect([wrong.status, codeOf(wrong), made.length]).toEqual([400, "ERR_INVALID_REQUEST", 1]);
  });

  it("with the files says why there is none, when the program gives the server no way to them", async () => {
    const id = await sessionWithTurn();
    const project = { id: "demo", name: "demo", branch: async () => "main" };
    const browser = await Browser.signIn(await lab.serve({ ports: { ...lab.ports, project } }));
    const body = { command_id: "fork-files-3", turn: 0, files: true };
    const refused = await browser.post(`/sessions/${id}/fork`, body);
    expect([refused.status, codeOf(refused)]).toEqual([501, "ERR_UNAVAILABLE"]);
    expect(JSON.parse(refused.text).error.message).toBe(NEEDS.forks);
  });
});
