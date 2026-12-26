/**
 * What a fork from a turn does not have, as the server sees it (plan H13 "fork"): the gaps are codes with their values, and a thing that was
 * not kept is said so, never shown as 0. The ledger is real: the turns are saved by the system principal as the runtime saves them, then
 * the page asks for the look and makes the fork.
 */
import type { JsonValue } from "@harness/protocol";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Lab } from "./support/lab.ts";
import { Browser, codeOf, dataOf } from "./support/web.ts";

interface Gap {
  readonly code: string;
  readonly [value: string]: unknown;
}
interface Look {
  readonly is_partial: boolean;
  readonly gaps: readonly Gap[];
  readonly pins: Record<string, Record<string, unknown>>;
}

let lab: Lab;
beforeAll(async () => {
  lab = await Lab.open();
});
afterAll(() => lab.close());

const A = "a".repeat(40);
const B = "b".repeat(40);

/** A conversation whose turns were saved with the given pinned states, in order: turn 0 first. */
async function sessionWith(pinned: readonly JsonValue[]): Promise<string> {
  const { session_id } = await lab.at.system.call("ledger.session_create", {
    surface: "studio",
    mode: "ask",
    model_profile: "replay",
    project_id: "demo",
    git_branch: "main",
  });
  for (const [turn_index, pinned_state] of pinned.entries())
    await lab.at.system.call("ledger.save_turn_snapshot", {
      session_id,
      turn_index,
      model_id: "replay",
      tokenizer_profile_id: "replay",
      context_budget: {},
      messages_manifest: [],
      hooks_executed: [],
      pinned_state,
    });
  return session_id;
}

async function browserOf(): Promise<Browser> {
  const server = await lab.serve({
    ports: { ...lab.ports, project: { id: "demo", name: "demo", branch: async () => "main" } },
  });
  return Browser.signIn(server);
}

describe("the look of a fork from a turn", () => {
  it("says what the fork does not have, as codes with their values, and pins what it has", async () => {
    const id = await sessionWith([
      {},
      { git_head_sha: A, modified_files: ["x.txt"], active_contract: { run_id: "r1" } },
      { git_head_sha: B, modified_files: [] },
    ]);
    const browser = await browserOf();
    const look = await browser.read<Look>(`/sessions/${id}/fork?turn=0`);
    expect(look.is_partial).toBe(true);
    expect(look.gaps).toEqual([
      // biome-ignore lint/suspicious/noThenProperty: the gap's wire name is then (with now); a plain record of the gap, not a promise
      { code: "base_moved", then: A, now: B },
      // biome-ignore lint/suspicious/noThenProperty: the gap's wire name is then (with now); a plain record of the gap, not a promise
      { code: "files_moved", then: 1, now: 0 },
      { code: "patch_not_kept", files: 1 },
      { code: "tool_versions_not_kept" },
    ]);
    expect(look.pins).toMatchObject({
      base: { kept: true, git_head_sha: A },
      uncommitted_patch: { kept: false, files: 1 },
      file_list: { kept: true, files: ["x.txt"] },
      contract: { kept: true },
      model: { kept: true, model_id: "replay" },
      tool_versions: { kept: false },
    });
  });

  it("says that a state was not kept, and does not show it as 0 or as empty", async () => {
    const id = await sessionWith([{}]);
    const browser = await browserOf();
    const look = await browser.read<Look>(`/sessions/${id}/fork?turn=0`);
    expect(look.gaps).toEqual([
      { code: "base_not_kept" },
      { code: "file_list_not_kept" },
      { code: "contract_not_kept" },
      { code: "tool_versions_not_kept" },
    ]);
    expect(look.pins).toMatchObject({
      base: { kept: false, git_head_sha: null },
      file_list: { kept: false, files: null },
      uncommitted_patch: { kept: false, files: null },
      contract: { kept: false },
    });
  });

  it("is refused for a turn that was never kept, and for a turn that is not a number", async () => {
    const id = await sessionWith([{}]);
    const browser = await browserOf();
    const missing = await browser.get(`/sessions/${id}/fork?turn=9`);
    expect([missing.status, codeOf(missing)]).toEqual([404, "ERR_NOT_FOUND"]);
    expect(JSON.parse(missing.text).error.message).toContain("nothing of this turn was kept");
    const words = await browser.get(`/sessions/${id}/fork?turn=first`);
    expect([words.status, codeOf(words)]).toEqual([400, "ERR_INVALID_REQUEST"]);
  });

  it("makes the fork with the same look in its answer, and once for one command", async () => {
    const id = await sessionWith([
      {},
      { git_head_sha: A, modified_files: ["x.txt"], active_contract: { run_id: "r1" } },
      { git_head_sha: B, modified_files: [] },
    ]);
    const browser = await browserOf();
    const body = { command_id: "fork-look-1", turn: 0 };
    const made = dataOf<Look & { session_id: string; parent_session_id: string }>(
      await browser.post(`/sessions/${id}/fork`, body),
    );
    expect(made.session_id).not.toBe(id);
    expect(made).toMatchObject({ parent_session_id: id, is_partial: true });
    expect(made.gaps).toEqual([
      // biome-ignore lint/suspicious/noThenProperty: the gap's wire name is then (with now); a plain record of the gap, not a promise
      { code: "base_moved", then: A, now: B },
      // biome-ignore lint/suspicious/noThenProperty: the gap's wire name is then (with now); a plain record of the gap, not a promise
      { code: "files_moved", then: 1, now: 0 },
      { code: "patch_not_kept", files: 1 },
      { code: "tool_versions_not_kept" },
    ]);
    const again = dataOf<{ session_id: string }>(await browser.post(`/sessions/${id}/fork`, body));
    expect(again.session_id).toBe(made.session_id);
  });
});
