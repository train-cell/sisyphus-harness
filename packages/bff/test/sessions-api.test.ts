/**
 * Sessions through the page: the list, one session, a new one, a message to it, and the stop of its one open run (plan Appendix C).
 * The kernel and its ledger are real. The continue port stands in for the terminal, which begins the run of a message and lives
 * outside this server; it only records what it is asked and answers with an ID.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Ports } from "../src/ports.ts";
import { NEEDS } from "../src/table.ts";
import type { Begun, RunList, RunView } from "../src/wire.ts";
import { isType, Lab, seqsIn, until } from "./support/lab.ts";
import { ALL, Browser, codeOf, dataOf, serve } from "./support/web.ts";

interface Shown {
  readonly session_id: string;
  readonly project_id: string | null;
  readonly parent_session_id: string | null;
  readonly forked_from_turn: number | null;
}

let lab: Lab;
beforeAll(async () => {
  lab = await Lab.open();
});
afterAll(() => lab.close());

const project = { id: "demo", name: "demo", branch: async () => "main" };
const goals: { session_id: string; goal: string }[] = [];
// stands in: the terminal that continues a session, which lives outside this server.
const continueRun: NonNullable<Ports["continueRun"]> = async (wish) => {
  goals.push(wish);
  return { run_id: `run-continued-${goals.length}`, session_id: wish.session_id } satisfies Begun;
};
const withPort = () => lab.serve({ ports: { ...lab.ports, project, continueRun } });
const sessionOf = async (browser: Browser, runId: string): Promise<string> =>
  (await browser.read<RunView>(`/runs/${runId}`)).run.session_id;
const others = { projects: new Set(["elsewhere"]) };

describe("the sessions of the page", () => {
  it("are listed for the projects of the person, and no other", async () => {
    await lab.run("run-listed");
    const server = await withPort();
    const browser = await Browser.signIn(server);
    const id = await sessionOf(browser, "run-listed");
    const listed = await browser.read<{ sessions: Shown[] }>("/sessions");
    expect(listed.sessions.map((one) => one.session_id)).toContain(id);
    const stranger = await Browser.signIn(server, others);
    const hidden = await stranger.read<{ sessions: Shown[] }>("/sessions");
    expect(hidden.sessions.map((one) => one.session_id)).not.toContain(id);
    const one = await stranger.get(`/sessions/${id}`);
    expect([one.status, codeOf(one)]).toEqual([404, "ERR_NOT_FOUND"]);
  });

  it("are those in which somebody has talked: the session of a trial takes no place among them", async () => {
    await lab.run("run-before-the-trial");
    const { session_id } = await lab.at.system.call("ledger.session_create", {
      ...{ command_id: "a-trial", surface: "eval", mode: "accept_edits" },
      ...{ model_profile: "replay", project_id: "demo" },
    });
    const browser = await Browser.signIn(await withPort());
    const listed = await browser.read<{ sessions: Shown[] }>("/sessions");
    expect(listed.sessions.map((one) => one.session_id)).not.toContain(session_id);
    const newest = await browser.read<{ sessions: Shown[]; has_more: boolean }>(
      "/sessions?limit=1",
    );
    expect(newest.sessions.map((one) => one.session_id)).toEqual([
      await sessionOf(browser, "run-before-the-trial"),
    ]);
  });

  it("do not have a question that somebody has asked beside a task in the terminal", async () => {
    await lab.run("run-before-the-aside");
    const { system } = lab.at;
    const { session_id } = await system.call("run.get", { run_id: "run-before-the-aside" });
    // stands in: `/aside` of the terminal (packages/cli/src/tui/aside.ts), whose fork has such an ID.
    const aside = await system.call("ledger.fork_session", {
      ...{ source_id: session_id, at_turn: 0, new_id: "aside-0123456789abcdef" },
    });
    const browser = await Browser.signIn(await withPort());
    const listed = await browser.read<{ sessions: Shown[] }>("/sessions");
    const ids = listed.sessions.map((one) => one.session_id);
    expect(ids).toContain(session_id);
    expect(ids).not.toContain(aside.session_id);
  });

  it("makes one session for one command, and not in a project that the person may not see", async () => {
    const server = await withPort();
    const browser = await Browser.signIn(server);
    const body = {
      command_id: "make-session-1",
      project_id: "demo",
      mode: "ask",
      model_profile: "replay",
    };
    const first = dataOf<Shown>(await browser.post("/sessions", body));
    expect(first.project_id).toBe("demo");
    const again = dataOf<Shown>(await browser.post("/sessions", body));
    expect(again.session_id).toBe(first.session_id);
    const read = await browser.read<Shown & { name: string | null }>(
      `/sessions/${first.session_id}`,
    );
    // A new conversation has no name yet, so its head says null for the name that the answer of the creation did not give.
    expect(read).toEqual({ ...first, name: null });
    const stranger = await Browser.signIn(server, others);
    const refused = await stranger.post("/sessions", { ...body, command_id: "make-session-2" });
    expect([refused.status, codeOf(refused)]).toEqual([404, "ERR_NOT_FOUND"]);
    const bad = await browser.post("/sessions", {
      ...body,
      command_id: "make-session-3",
      mode: "yolo",
    });
    expect([bad.status, codeOf(bad)]).toEqual([400, "ERR_INVALID_REQUEST"]);
  });
});

describe("the list of runs", () => {
  const ids = async (browser: Browser, words = "") =>
    (await browser.read<RunList>(`/runs${words}`)).runs.map((one) => one.run_id);

  it("has the newest first, and only those that work when the page wants that", async () => {
    const first = await lab.run("run-list-first");
    await lab.run("run-list-second");
    await first.ends();
    const browser = await Browser.signIn(await withPort());
    const all = await ids(browser);
    expect(all.indexOf("run-list-second")).toBeLessThan(all.indexOf("run-list-first"));
    expect(all).toContain("run-list-first");
    const open = await ids(browser, "?open=true");
    expect(open).toContain("run-list-second");
    expect(open).not.toContain("run-list-first");
    const ended = (await browser.read<RunList>("/runs")).runs.find(
      (one) => one.run_id === "run-list-first",
    );
    expect(ended).toMatchObject({ project_id: "demo", state: "cancelled", origin_id: "user" });
    const id = await sessionOf(browser, "run-list-second");
    expect(await ids(browser, `?session_id=${id}`)).toEqual(["run-list-second"]);
    expect(await ids(browser, "?origin_id=cron_run")).toEqual([]);
    expect(await ids(browser, "?limit=1")).toHaveLength(1);
    // The contract of the run knows how its project is called, and the summary has only the ID.
    const { contract } = await lab.at.system.call("run.get", { run_id: "run-list-second" });
    expect((await browser.read<RunList>("/runs?limit=1")).projects).toEqual({
      demo: contract.project.display_name,
    });
  });

  it("gives a session for some projects all of its own, however many newer ones others have", async () => {
    await lab.run("run-list-other", "other-project");
    for (const at of [1, 2, 3]) await lab.run(`run-list-newer-${at}`);
    const server = await withPort();
    const narrow = await Browser.signIn(server, { projects: new Set(["other-project"]) });
    expect(await ids(narrow, "?limit=1")).toEqual(["run-list-other"]);
    expect(await ids(narrow, "?project_id=demo")).toEqual([]);
    const { sessions } = await narrow.read<{ sessions: Shown[] }>("/sessions?limit=1");
    expect(sessions.map((one) => one.project_id)).toEqual(["other-project"]);
    expect(await ids(await Browser.signIn(server, others))).toEqual([]);
  });

  it("says when there are more than it shows, for one project, for several and for the whole person", async () => {
    for (const at of [1, 2, 3])
      await lab.run(`run-list-more-${at}`, at === 2 ? "more-b" : "more-a");
    const server = await withPort();
    const several = await Browser.signIn(server, { projects: new Set(["more-a", "more-b"]) });
    const person = await Browser.signIn(server);
    type Page = { has_more: boolean; runs?: unknown[]; sessions?: unknown[] };
    for (const list of ["/runs", "/sessions"]) {
      const page = async (browser: Browser, words: string) => {
        const { has_more, runs, sessions } = await browser.read<Page>(`${list}?${words}`);
        return [has_more, (runs ?? sessions)?.length];
      };
      expect(await page(several, "limit=2"), list).toEqual([true, 2]);
      expect(await page(several, "limit=3"), list).toEqual([false, 3]);
      expect(await page(several, "limit=1&project_id=more-a"), list).toEqual([true, 1]);
      expect(await page(several, "limit=1&project_id=more-b"), list).toEqual([false, 1]);
      expect(await page(person, "limit=1"), list).toEqual([true, 1]);
    }
  });

  it("refuses a word that the contract does not have", async () => {
    const browser = await Browser.signIn(await withPort());
    for (const words of ["origin_id=nobody", "open=yes", "open=false", "limit=0", "limit=201"]) {
      const said = await browser.get(`/runs?${words}`);
      expect([words, said.status, codeOf(said)]).toEqual([words, 400, "ERR_INVALID_REQUEST"]);
    }
  });
});

describe("a message to a session", () => {
  it("begins one run for one command, and only in a session that has a project", async () => {
    const bare = (
      await lab.at.system.call("ledger.session_create", {
        surface: "studio",
        mode: "ask",
        model_profile: "replay",
      })
    ).session_id;
    const server = await withPort();
    const browser = await Browser.signIn(server);
    const none = await browser.post(`/sessions/${bare}/messages`, {
      command_id: "message-none",
      text: "Γεια",
    });
    expect([none.status, codeOf(none)]).toEqual([409, "ERR_NO_PROJECT"]);
    await lab.run("run-message-home");
    const id = await sessionOf(browser, "run-message-home");
    const body = { command_id: "message-one", text: "Γεια σου" };
    const first = dataOf<Begun>(await browser.post(`/sessions/${id}/messages`, body));
    expect(first.run_id).toBe(`run-continued-${goals.length}`);
    const repeat = dataOf<Begun>(await browser.post(`/sessions/${id}/messages`, body));
    expect(repeat).toEqual(first);
    expect(goals.filter((wish) => wish.session_id === id)).toEqual([
      { session_id: id, goal: "Γεια σου" },
    ]);
  });

  it("is unavailable without the port that begins it, and the list says why", async () => {
    const server = await lab.serve({ ports: { ...lab.ports, project } });
    const browser = await Browser.signIn(server);
    await lab.run("run-message-none");
    const id = await sessionOf(browser, "run-message-none");
    const answer = await browser.post(`/sessions/${id}/messages`, {
      command_id: "message-unbuilt",
      text: "x",
    });
    expect([answer.status, codeOf(answer)]).toEqual([501, "ERR_UNAVAILABLE"]);
    expect(JSON.parse(answer.text).error.message).toBe(NEEDS.continue);
    const listed = await browser.read<{ unavailable: { path: string; reason: string }[] }>(
      "/capabilities",
    );
    expect(listed.unavailable).toContainEqual(
      expect.objectContaining({ path: "/api/v1/sessions/:id/messages", reason: NEEDS.continue }),
    );
  });

  it("is unavailable without the system connection, and so is the list of sessions", async () => {
    const server = await serve();
    const browser = await Browser.signIn(server, ALL);
    const answer = await browser.get("/sessions");
    expect([answer.status, codeOf(answer)]).toEqual([501, "ERR_UNAVAILABLE"]);
    expect(JSON.parse(answer.text).error.message).toBe(NEEDS.system);
    const listed = await browser.read<{ unavailable: { path: string; reason: string }[] }>(
      "/capabilities",
    );
    expect(listed.unavailable).toContainEqual(
      expect.objectContaining({ path: "/api/v1/sessions", reason: NEEDS.system }),
    );
  });
});

describe("the stop of a session's one open run", () => {
  it("stops that run once for one command", async () => {
    await lab.run("run-session-stop");
    const server = await withPort();
    const browser = await Browser.signIn(server);
    const id = await sessionOf(browser, "run-session-stop");
    const { run } = await browser.read<RunView>("/runs/run-session-stop");
    const body = {
      command_id: "stop-session-1",
      expected_revision: run.lease_epoch,
      reason: "αρκετά",
    };
    const answers = await Promise.all(
      [1, 2].map(() => browser.post(`/sessions/${id}/cancel`, body)),
    );
    for (const answer of answers)
      expect(dataOf<{ run: { state: string } }>(answer).run.state).toBe("cancelled");
    expect((await browser.read<RunView>("/runs/run-session-stop")).run.state).toBe("cancelled");
    // A stop without its command ID is refused before the kernel is asked.
    const bare = await browser.post(`/sessions/${id}/cancel`, {
      expected_revision: run.lease_epoch,
    });
    expect([bare.status, codeOf(bare)]).toEqual([400, "ERR_INVALID_REQUEST"]);
  });

  it("refuses when the session has no open run, and when it has more than one", async () => {
    await lab.run("run-two-a");
    const server = await withPort();
    const browser = await Browser.signIn(server);
    const id = await sessionOf(browser, "run-two-a");
    await lab.run("run-two-b", "demo", id);
    const several = await browser.post(`/sessions/${id}/cancel`, {
      command_id: "stop-several",
      expected_revision: 0,
    });
    expect([several.status, codeOf(several)]).toEqual([409, "ERR_AMBIGUOUS_RUN"]);
    for (const runId of ["run-two-a", "run-two-b"]) {
      const { run } = await browser.read<RunView>(`/runs/${runId}`);
      const stopped = await browser.post(`/runs/${runId}/cancel`, {
        command_id: `stop-${runId}`,
        expected_revision: run.lease_epoch,
      });
      expect(stopped.status).toBe(200);
    }
    const none = await browser.post(`/sessions/${id}/cancel`, {
      command_id: "stop-none",
      expected_revision: 0,
    });
    expect([none.status, codeOf(none)]).toEqual([409, "ERR_NO_OPEN_RUN"]);
  });
});

describe("the events of a session", () => {
  it("follows its one run from the cursor, and refuses when it has two runs", async () => {
    const worker = await lab.run("run-events-s");
    await worker.says("α", "β");
    const server = await withPort();
    const browser = await Browser.signIn(server);
    const id = await sessionOf(browser, "run-events-s");
    const after = await until(browser.followSession(id, 1), isType("live"));
    expect(seqsIn(after)).toEqual([2]);
    await lab.run("run-events-two", "demo", id);
    const several = await browser.get(`/sessions/${id}/events`);
    expect([several.status, codeOf(several)]).toEqual([409, "ERR_AMBIGUOUS_RUN"]);
  });
});

describe("the names of the sessions", () => {
  const kept = new Map<string, string>();
  // stands in: the names that the terminal keeps in its folder. The real port reads and writes the same files.
  const names: NonNullable<Ports["names"]> = {
    read: async () => new Map(kept),
    give: async (session_id, words) => {
      const other = [...kept].find(([id, name]) => id !== session_id && name === words);
      if (other !== undefined) return { refused: `"${words}" is the name of ${other[0]} already` };
      kept.set(session_id, words);
      return { name: words };
    },
    take: async (session_id) => {
      kept.delete(session_id);
    },
  };
  const withNames = () => lab.serve({ ports: { ...lab.ports, project, names } });

  it("shows the name that the person gave a conversation in its list and its head, and null where there is none", async () => {
    await lab.run("run-named-a");
    await lab.run("run-named-b");
    const server = await withNames();
    const browser = await Browser.signIn(server);
    const first = await sessionOf(browser, "run-named-a");
    const second = await sessionOf(browser, "run-named-b");
    // The page sends a number with every wish, as for each other change.
    const wish = { command_id: "wish-name-1", name: "Ταξίδι" };
    const given = await browser.change("PUT", `/sessions/${first}/name`, wish);
    expect([given.status, codeOf(given)]).toEqual([200, "ok"]);
    const listed = await browser.read<{ sessions: { session_id: string; name: string | null }[] }>(
      "/sessions",
    );
    const byId = new Map(listed.sessions.map((one) => [one.session_id, one.name]));
    expect(byId.get(first)).toBe("Ταξίδι");
    expect(byId.get(second)).toBeNull();
    const head = await browser.read<{ name: string | null }>(`/sessions/${first}`);
    expect(head.name).toBe("Ταξίδι");
  });

  it("stands with each run of the conversation and with each place where words were found", async () => {
    await lab.run("run-named-h");
    const browser = await Browser.signIn(await withNames());
    const id = await sessionOf(browser, "run-named-h");
    await lab.at.system.call("ledger.append_entry", {
      ...{ entry_id: "entry-named-h", session_id: id, turn_index: 1, role: "assistant" },
      ...{ body: "Η πυξίδα δείχνει βόρεια.", command_id: "cmd-named-h" },
    });
    const search = `/sessions/search?q=${encodeURIComponent("πυξιδα")}`;
    const nameOf = async () => [
      (await browser.read<RunList>(`/runs?session_id=${id}`)).runs.map((run) => run.conversation),
      (await browser.read<{ items: { conversation: string | null }[] }>(search)).items.map(
        (hit) => hit.conversation,
      ),
    ];
    expect(await nameOf()).toEqual([[null], [null]]);
    await browser.change("PUT", `/sessions/${id}/name`, { name: "Πυξίδα" });
    expect(await nameOf()).toEqual([["Πυξίδα"], ["Πυξίδα"]]);
  });

  it("is taken away by an empty name, and the list says null again", async () => {
    await lab.run("run-named-c");
    const browser = await Browser.signIn(await withNames());
    const id = await sessionOf(browser, "run-named-c");
    await browser.change("PUT", `/sessions/${id}/name`, { name: "Προσωρινό" });
    const taken = await browser.change("PUT", `/sessions/${id}/name`, { name: "" });
    expect(taken.status).toBe(200);
    expect(await browser.read<{ name: string | null }>(`/sessions/${id}`)).toMatchObject({
      name: null,
    });
  });

  it("refuses a name that another conversation has, and says whose it is", async () => {
    await lab.run("run-named-d");
    await lab.run("run-named-e");
    const browser = await Browser.signIn(await withNames());
    const first = await sessionOf(browser, "run-named-d");
    const second = await sessionOf(browser, "run-named-e");
    await browser.change("PUT", `/sessions/${first}/name`, { name: "Κοινό" });
    const twice = await browser.change("PUT", `/sessions/${second}/name`, { name: "Κοινό" });
    expect([twice.status, codeOf(twice)]).toEqual([400, "ERR_INVALID_REQUEST"]);
    expect(JSON.parse(twice.text).error.message).toContain(first);
  });

  it("is unavailable without the port that keeps names, and the head still answers", async () => {
    await lab.run("run-named-f");
    const browser = await Browser.signIn(await lab.serve({ ports: { ...lab.ports, project } }));
    const id = await sessionOf(browser, "run-named-f");
    const given = await browser.change("PUT", `/sessions/${id}/name`, { name: "Χωρίς" });
    expect([given.status, codeOf(given)]).toEqual([501, "ERR_UNAVAILABLE"]);
    const head = await browser.get(`/sessions/${id}`);
    expect([head.status, JSON.parse(head.text).data.name]).toEqual([200, null]);
  });
});
