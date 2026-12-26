/**
 * The snapshots of a turn and a fork from one (plan Appendix C, H1). The ledger is real: a snapshot is saved by the system principal
 * as the runtime does it, then the page reads it and forks from it.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { NEEDS } from "../src/table.ts";
import { Lab } from "./support/lab.ts";
import { ALL, Browser, codeOf, dataOf, serve } from "./support/web.ts";

interface Snapshot {
  readonly session_id: string;
  readonly turn_index: number;
}
interface Shown {
  readonly session_id: string;
  readonly parent_session_id: string | null;
  readonly forked_from_turn: number | null;
}

let lab: Lab;
beforeAll(async () => {
  lab = await Lab.open();
});
afterAll(() => lab.close());

const others = { projects: new Set(["elsewhere"]) };

async function savedSession(): Promise<string> {
  const { session_id } = await lab.at.system.call("ledger.session_create", {
    surface: "studio",
    mode: "ask",
    model_profile: "replay",
    project_id: "demo",
    git_branch: "δοκιμή",
  });
  await lab.at.system.call("ledger.save_turn_snapshot", {
    session_id,
    turn_index: 0,
    model_id: "replay",
    tokenizer_profile_id: "replay",
    context_budget: {},
    messages_manifest: [],
    hooks_executed: [],
    pinned_state: {},
  });
  return session_id;
}

describe("a turn of a session", () => {
  it("is read as the runtime saved it, and a fork from it is a new session once for one command", async () => {
    const id = await savedSession();
    const server = await lab.serve({
      ports: { ...lab.ports, project: { id: "demo", name: "demo", branch: async () => "main" } },
    });
    const browser = await Browser.signIn(server);
    const turn = await browser.read<Snapshot>(`/sessions/${id}/snapshots/0`);
    // The fields are the ones the runtime saved, as the kernel keeps them: the model, the messages, the hooks and the pinned state.
    expect(turn).toMatchObject({
      session_id: id,
      turn_index: 0,
      model_id: "replay",
      messages_manifest: [],
      hooks_executed: [],
      pinned_state: {},
    });
    expect(turn).toHaveProperty("compaction_diff");
    const body = { command_id: "fork-turn-0", turn: 0 };
    const fork = dataOf<Shown>(await browser.post(`/sessions/${id}/fork`, body));
    expect(fork).toMatchObject({ parent_session_id: id, forked_from_turn: 0 });
    expect(fork.session_id).not.toBe(id);
    const again = dataOf<Shown>(await browser.post(`/sessions/${id}/fork`, body));
    expect(again.session_id).toBe(fork.session_id);
  });

  it("is refused for a turn that was never saved, for a session of another project, and for a turn that is not a number", async () => {
    const id = await savedSession();
    const server = await lab.serve({
      ports: { ...lab.ports, project: { id: "demo", name: "demo", branch: async () => "main" } },
    });
    const browser = await Browser.signIn(server);
    const missing = await browser.get(`/sessions/${id}/snapshots/9`);
    expect(missing.status).toBeGreaterThanOrEqual(400);
    expect(codeOf(missing)).not.toBe("ok");
    const stranger = await Browser.signIn(server, others);
    const hidden = await stranger.get(`/sessions/${id}/snapshots/0`);
    expect([hidden.status, codeOf(hidden)]).toEqual([404, "ERR_NOT_FOUND"]);
    const words = await browser.get(`/sessions/${id}/snapshots/first`);
    expect([words.status, codeOf(words)]).toEqual([400, "ERR_INVALID_REQUEST"]);
  });

  it("is listed with the turns of its session, and a session of another project is not listed", async () => {
    const id = await savedSession();
    const server = await lab.serve({
      ports: { ...lab.ports, project: { id: "demo", name: "demo", branch: async () => "main" } },
    });
    const browser = await Browser.signIn(server);
    const listed = await browser.read<{
      items: { turn_index: number; model_id: string }[];
      next_cursor: string | null;
    }>(`/sessions/${id}/snapshots`);
    expect(listed.items).toEqual([expect.objectContaining({ turn_index: 0, model_id: "replay" })]);
    expect(listed.next_cursor).toBeNull();
    const stranger = await Browser.signIn(server, others);
    const hidden = await stranger.get(`/sessions/${id}/snapshots`);
    expect([hidden.status, codeOf(hidden)]).toEqual([404, "ERR_NOT_FOUND"]);
    // A server without the system connection says so, and does not invent a list.
    const bareBrowser = await Browser.signIn(await serve(), ALL);
    const bare = await bareBrowser.get("/sessions/session-none/snapshots");
    expect([bare.status, codeOf(bare)]).toEqual([501, "ERR_UNAVAILABLE"]);
    expect(JSON.parse(bare.text).error.message).toBe(NEEDS.system);
    const forked = await bareBrowser.post("/sessions/session-none/fork", {
      command_id: "fork-none-1",
      turn: 0,
    });
    expect([forked.status, codeOf(forked)]).toEqual([501, "ERR_UNAVAILABLE"]);
    expect(JSON.parse(forked.text).error.message).toBe(NEEDS.system);
  });
});
