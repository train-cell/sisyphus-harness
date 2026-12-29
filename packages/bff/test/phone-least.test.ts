/**
 * What a paired phone is given of the records that it shares with the page of this computer (plan §C "Home network", H13, H15). A phone can
 * be lost, so it gets the parts that its page shows and no other: no folder, no command, no word of a question that it may not answer, no
 * note of the owner and no cost. Every record here has those things in it, and the page of this computer still gets them whole.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { WebServer } from "../src/server.ts";
import type {
  Health,
  HealthInside,
  PhoneSessions,
  QuestionList,
  RunView,
  SessionView,
} from "../src/wire.ts";
import {
  homeSend,
  Phone,
  type TestCertificate,
  testCertificate,
  typeWords,
} from "./support/home.ts";
import { Lab, type Worker } from "./support/lab.ts";
import { type Answer, Browser, codeOf, dataOf } from "./support/web.ts";

let lab: Lab;
let certificate: TestCertificate;
beforeAll(async () => {
  lab = await Lab.open();
  certificate = testCertificate();
}, 60_000);
afterAll(() => lab.close());

const atHome = () => ({
  home: { address: "127.0.0.1", port: 0, cert: certificate.cert, key: certificate.key },
});
async function phoneOf(server: WebServer, owner: Browser, acts_for_owner: boolean): Promise<Phone> {
  const { words } = dataOf<{ words: string }>(
    await owner.post("/devices/pair", { acts_for_owner }),
  );
  const paired = await typeWords(server, certificate, words);
  expect(paired.status, paired.text).toBe(201);
  return new Phone(server, certificate, paired);
}

/** A run in a conversation as the terminal makes one: with its folder, and with the copy in which it works. */
async function runInFolder(run_id: string): Promise<{ worker: Worker; session_id: string }> {
  // The folder of the project is there once a run has worked in it.
  await (await lab.run(`${run_id}-first`)).ends();
  const { session_id } = await lab.at.system.call("ledger.session_create", {
    ...{ surface: "tui", mode: "ask", model_profile: "mine/own-model", project_id: "demo" },
    ...{ repo_root: lab.root, worktree_path: `${lab.root}/own-copy`, git_branch: "main" },
  });
  return { worker: await lab.run(run_id, "demo", session_id), session_id };
}
/** The names of all members of an answer, however deep. */
function namesIn(value: unknown, found = new Set<string>()): Set<string> {
  if (Array.isArray(value)) for (const one of value) namesIn(one, found);
  else if (value !== null && typeof value === "object")
    for (const [name, one] of Object.entries(value)) {
      found.add(name);
      namesIn(one, found);
    }
  return found;
}
const TELLING = [
  ...["root", "repo_root", "worktree_path", "model_profile", "target", "effects", "usage", "caps"],
  ...["cost_usd", "summary", "answers", "privacy", "tool_classes", "editable_scope", "corrections"],
];

describe("a record that a phone reads", () => {
  it("has no folder of a conversation, and the page of this computer still has it", async () => {
    const server = await lab.serve(atHome());
    const owner = await Browser.signIn(server);
    const { worker, session_id } = await runInFolder("run-least-folder");
    worker.leaves();
    expect((await owner.get("/sessions?limit=20")).text).toContain(`${lab.root}/own-copy`);
    for (const acts of [false, true]) {
      const phone = await phoneOf(server, owner, acts);
      const listed = await phone.ask("GET", "/sessions?limit=20");
      expect(listed.text).toContain(session_id);
      expect(listed.text).not.toContain(lab.root);
      const [first] = dataOf<{ sessions: object[] }>(listed).sessions;
      expect(Object.keys(first ?? {}).sort()).toEqual([
        ...["created_at", "git_branch", "mode", "name", "project_name", "session_id", "status"],
        "updated_at",
      ]);
    }
  }, 60_000);

  it("lists the conversations of the person and none of a job, and no run without its conversation: what a job does stands at the computer", async () => {
    const server = await lab.serve(atHome());
    const owner = await Browser.signIn(server);
    const { worker, session_id } = await runInFolder("run-least-mine");
    worker.leaves();
    // The newest conversation is the one of a job, as it is each morning.
    const job = await lab.at.system.call("ledger.session_create", {
      ...{ surface: "cron", mode: "ask", model_profile: "replay", project_id: "demo" },
      ...{ repo_root: lab.root, git_branch: "main" },
    });
    expect((await owner.get("/sessions?limit=1")).text).toContain(job.session_id);
    const phone = await phoneOf(server, owner, true);
    const { sessions } = await phone.read<PhoneSessions>("/sessions?limit=1");
    expect(sessions.map((one) => one.session_id)).toEqual([session_id]);
    expect((await phone.ask("GET", "/sessions")).text).not.toContain(job.session_id);
    const all = await phone.ask("GET", "/runs?limit=50");
    expect([all.status, codeOf(all)]).toEqual([400, "ERR_INVALID_REQUEST"]);
    const mine = await phone.ask("GET", `/runs?session_id=${session_id}`);
    expect(mine.text).toContain("run-least-mine");
    expect((await owner.get("/runs?limit=50")).status).toBe(200);
  }, 60_000);

  it("says where a run stands and what proves it: no folder, no command, no cost, and no word of a question that the owner answered", async () => {
    const server = await lab.serve(atHome());
    const owner = await Browser.signIn(server);
    const { worker } = await runInFolder("run-least-view");
    await worker.event({
      event_type: "tool_start",
      payload: { turn: 1, call: 0, tool: "shell", summary: "notes" },
      effects: [{ kind: "tool_call", target: `cat ${lab.root}/least-notes.txt` }],
    });
    const question = await lab.question("run-least-view", "git push origin least-branch");
    await lab.at.owner.call("trust.approval_resolve", {
      ...{ command_id: "cmd-least-denied", approval_id: question.approval_id, decision: "denied" },
      ...{ decided_by: { kind: "owner", id: "owner" }, decided_by_surface: "studio" },
      ...{ decision_revision: question.decision_revision, decided_utc: new Date().toISOString() },
    });
    await worker.ends();
    worker.leaves();
    const whole = await owner.get("/runs/run-least-view");
    for (const told of [lab.root, "git push origin least-branch", "least-notes.txt", "cat note.md"])
      expect(whole.text, told).toContain(told);
    for (const acts of [false, true]) {
      const phone = await phoneOf(server, owner, acts);
      const seen = await phone.ask("GET", "/runs/run-least-view");
      expect(seen.status, seen.text).toBe(200);
      expect(seen.text).not.toMatch(/git push|least-branch|least-notes|cat note\.md/);
      expect(seen.text).not.toContain(lab.root);
      const view = dataOf<RunView>(seen);
      expect([...namesIn(view)].filter((name) => TELLING.includes(name))).toEqual([]);
      // What the page of the phone counts and says is all there.
      expect([view.run.state, view.branch]).toEqual(["cancelled", "main"]);
      expect(view.run.receipt?.checks).toEqual([]);
      expect(view.run.contract.acceptance_checks).toEqual([{ check_id: "note", kind: "command" }]);
      expect(view.approvals.questions).toEqual([]);
    }
  }, 60_000);

  it("names no other row of the server in its health, because none of them is there for a phone", async () => {
    const server = await lab.serve(atHome());
    const owner = await Browser.signIn(server);
    const reader = await phoneOf(server, owner, false);
    const inside = await owner.read<HealthInside>("/health");
    expect(inside.unavailable).toContain("GET /api/v1/doctor");
    const seen = dataOf<HealthInside>(await reader.ask("GET", "/health"));
    expect(seen.kernel.status).toBe("ok");
    // This server has no way to continue a session, and that row is one of the phone.
    expect(seen.unavailable).toContain("POST /api/v1/sessions/:id/messages");
    expect(seen.unavailable.join(" ")).not.toMatch(/doctor|providers|memory|devices|evolve|cron/);
    // Whoever has no session hears less.
    const outside = await homeSend(server, certificate, "GET", "/api/v1/health");
    expect(dataOf<Health>(outside)).toEqual({ status: "ok", api: 1 });
  }, 60_000);

  it("says why something failed by its code alone: the words of a failure can name a folder", async () => {
    // stands in: the look at the files of a project whose folder is gone. It fails with the words that the system gives it.
    const changes = () =>
      Promise.reject(
        Object.assign(new Error(`ENOENT: no such folder, lstat '${lab.root}/gone'`), {
          code: "ERR_UNAVAILABLE",
        }),
      );
    const server = await lab.serve({ ...atHome(), ports: { ...lab.ports, changes } });
    const owner = await Browser.signIn(server);
    const { worker } = await runInFolder("run-least-gone");
    worker.leaves();
    const path = "/files/diff?run=run-least-gone";
    const [here, there]: Answer[] = [
      await owner.get(path),
      await (await phoneOf(server, owner, true)).ask("GET", path),
    ];
    expect(here?.text).toContain(`${lab.root}/gone`);
    expect([there?.status, there && codeOf(there)]).toEqual([here?.status, "ERR_UNAVAILABLE"]);
    expect(there?.text).not.toContain(lab.root);
  }, 60_000);

  it("has no words of the kernel either while nobody knows the phone yet: a pairing that it refuses is told by its code", async () => {
    const server = await lab.serve(atHome());
    const owner = await Browser.signIn(server);
    const { words } = dataOf<{ words: string }>(await owner.post("/devices/pair", {}));
    // The owner asks for a code in the terminal, and the kernel has room for one. The words of the page are worth nothing now.
    await lab.at.owner.call("trust.device_pair", {});
    const refused = await typeWords(server, certificate, words);
    expect([refused.status, codeOf(refused)]).toEqual([404, "ERR_NOT_FOUND"]);
    const { message } = (JSON.parse(refused.text) as { error: { message: string } }).error;
    expect(message).toBe("this did not work now. The computer says more");
  }, 60_000);
});

describe("the events that a phone follows", () => {
  /** Everything that a phone gets of a run, over both ways, until `last` has come. */
  async function told(phone: Phone, run_id: string, last: string): Promise<string[]> {
    const texts: string[] = [];
    for (const stream of [await phone.open(`/runs/${run_id}/events`), await phone.follow(run_id)]) {
      await expect.poll(() => stream.text(), { timeout: 10_000 }).toContain(last);
      texts.push(stream.text());
      stream.close();
    }
    return texts;
  }

  it("say what its page shows of each and nothing else: no question in a review, no note, no cost, no file of the setup", async () => {
    const server = await lab.serve(atHome());
    const owner = await Browser.signIn(server);
    const { worker } = await runInFolder("run-least-events");
    const status = (payload: Record<string, unknown>) =>
      worker.event({ event_type: "status", payload: payload as never });
    await status({ phase: "setup", model: "mine/own-model", instructions: ["HIDDEN-setup.md"] });
    await status({
      phase: "review",
      decision: "ask",
      reason: "HIDDEN-why",
      summary: "HIDDEN-asks",
    });
    await status({ phase: "answer", turn: 1, use: { cost: 7.25, tokens: 4_321 } });
    await status({ phase: "check", check_id: "tests", outcome: "passed", detail: "HIDDEN-detail" });
    await status({ phase: "steered", note: "HIDDEN-steered" });
    // The model asks the person, and a phone is where the person may be.
    await status({ phase: "asks", question: "Which one?", choices: ["red"], by: "HIDDEN-by" });
    await status({ phase: "asks_over", answer: "HIDDEN-answer" });
    await status({ phase: "retry", reason: "rate_limit", drop_text: true, rule: "HIDDEN-rule" });
    // The names of the keys of the person stay at the computer.
    await status({ phase: "retry", reason: "limit", key: "HIDDEN-key", instead_of: "HIDDEN-old" });
    const until = "2026-12-28T14:30:00.000Z";
    await status({ phase: "retry", reason: "quota", until, pictures_left: 3, said: "HIDDEN-said" });
    const attached = { went: ["went.png"], stayed: ["stayed.txt: closed"], root: "HIDDEN-root" };
    await status({ phase: "attached", ...attached });
    await status({ phase: "near_limit", limit: "day", percent: 71, spent: 7.25, most: 4_321 });
    await status({ phase: "waits_for_turn", below: "run-of-agent", asked_by: "HIDDEN-title" });
    await status({ phase: "waits_for_turn", loaded: ["chat:30b"], server: "HIDDEN-server" });
    await status({ phase: "puts_out", model: "HIDDEN-model", loaded: ["chat:7b"] });
    const far = { turn: 1, call: "c", tool: "mcp__demo__far", done: 4, of: 10 };
    await status({ phase: "call_progress", ...far, text: "HIDDEN-folder" });
    await worker.event({
      event_type: "tool_start",
      payload: { turn: 1, call: 0, tool: "read", summary: "read notes.md", more: "HIDDEN-call" },
    });
    await worker.event({
      event_type: "tool_result",
      payload: { turn: 1, call: 0, tool: "read", ok: false, code: "ERR_TOOL", output: "HIDDEN-o" },
    });
    await worker.event({ event_type: "approval_needed", payload: { summary: "HIDDEN-push" } });
    await worker.says("the last word");
    await lab.at.system.call("run.cancel", {
      run_id: "run-least-events",
      reason: "HIDDEN-note of the owner",
    });
    worker.leaves();
    let whole = "";
    for await (const message of owner.follow("run-least-events")) {
      whole += JSON.stringify(message);
      if (message.type === "ended") break;
    }
    expect(whole.match(/HIDDEN-/g)?.length).toBeGreaterThan(9);
    for (const acts of [false, true]) {
      const phone = await phoneOf(server, owner, acts);
      for (const text of await told(phone, "run-least-events", "ended")) {
        // The numbers by themselves: the ID of a command or a time can have the same digits in it.
        expect(text).not.toMatch(/HIDDEN-|(?<![\w.:-])(?:7\.25|4321)(?![\w.-])|"use"/u);
        // The parts from which its page is drawn are there.
        const questions = ["Which one?", "red", "asks_over"];
        const calls = [
          "read notes.md",
          "ERR_TOOL",
          "tests",
          "rate_limit",
          "went.png",
          "stayed.txt",
        ];
        for (const part of ["the last word", ...calls, ...questions])
          expect(text, part).toContain(part);
        expect(text).toContain('"drop_text":true');
        expect(text).toContain(`"until":"${until}"`);
        expect(text).toContain('"pictures_left":3');
        // That a limit comes near, and how near, without what it is.
        expect(text).toMatch(/"limit":"day","percent":71|"percent":71,"limit":"day"/);
        // An agent of the run waits for its turn, and not the run itself.
        expect(text).toContain('"below":"run-of-agent"');
        // Which models are in memory, as its page of the computer says it too.
        expect(text).toContain('"loaded":["chat:30b"]');
        expect(text).toContain('"loaded":["chat:7b"]');
        expect(text).toContain('"terminal_state":"cancelled"');
      }
    }
  }, 60_000);

  it("a beginning that is gone comes back as where the run stands, without its folder", async () => {
    const server = await lab.serve(atHome());
    const owner = await Browser.signIn(server);
    const { worker } = await runInFolder("run-least-reset");
    await worker.says(...Array.from({ length: 9 }, (_, at) => `piece ${at}`));
    lab.ledger(
      "DELETE FROM stream_events WHERE run_id = ? AND run_seq IN (2, 3)",
      "run-least-reset",
    );
    for await (const message of owner.follow("run-least-reset")) {
      if (message.type !== "reset") continue;
      expect(message.run.contract.project.root).toBe(lab.root);
      break;
    }
    const reader = await phoneOf(server, owner, false);
    for (const text of await told(reader, "run-least-reset", '"why":"expired"')) {
      expect(text).toContain('"state":"');
      expect(text).not.toContain(lab.root);
      expect(text).not.toMatch(/cat note\.md|allowed_providers/);
    }
    worker.leaves();
  }, 60_000);
});

describe("a phone that the owner lets answer later", () => {
  it("may answer and write from then on, in the session that it has: the kernel says it, and not the moment of the pairing", async () => {
    const begun: string[] = [];
    // stands in: the terminal that begins the run of a message.
    const continueRun = async ({ session_id, goal }: { session_id: string; goal: string }) => {
      begun.push(goal);
      return { run_id: "run-least-said", session_id };
    };
    // stands in: the way of the terminal to a run that works.
    const steer = async ({ text }: { text: string }) => {
      begun.push(`told ${text}`);
      return true;
    };
    const talk = { steer } as never;
    const server = await lab.serve({ ...atHome(), ports: { ...lab.ports, continueRun, talk } });
    const owner = await Browser.signIn(server);
    const phone = await phoneOf(server, owner, false);
    const { worker, session_id } = await runInFolder("run-least-later");
    worker.leaves();
    const tell = (id: string) =>
      phone.ask("POST", `/sessions/${session_id}/steer`, { command_id: id, text: "SQLite" });
    expect(codeOf(await tell("cmd-least-tell-before"))).toBe("ERR_DENIED");
    const say = (id: string) =>
      phone.ask("POST", `/sessions/${session_id}/messages`, { command_id: id, text: "Go on" });
    expect(codeOf(await say("cmd-least-before"))).toBe("ERR_DENIED");
    // `devices allow` in the terminal does exactly this.
    await lab.at.owner.call("trust.device_pair", { device_id: phone.id, acts_for_owner: true });
    const { approval_id } = await lab.question("run-least-later", "touch later.txt");
    const list = await phone.read<QuestionList>("/approvals");
    expect(list.questions.map((one) => one.approval_id)).toEqual([approval_id]);
    expect(list.phone).toMatchObject({ acts: true, at_computer: 0 });
    expect((await phone.read<SessionView>("/auth/session")).phone).toEqual({ acts: true });
    expect((await say("cmd-least-after")).status).toBe(201);
    expect((await tell("cmd-least-tell-after")).status).toBe(200);
    expect(begun).toEqual(["Go on", "told SQLite"]);
  }, 60_000);
});

describe("the name of a conversation on a phone", () => {
  it("is read by the phone, and the phone gives none: its listener does not serve the row, and no name is kept", async () => {
    const { session_id } = await runInFolder("run-phone-name");
    // stands in: the names of the computer. `given` records every name that the server keeps: a phone must leave it empty.
    const given: string[] = [];
    const server = await lab.serve({
      ...atHome(),
      ports: {
        ...lab.ports,
        names: {
          read: async () => new Map([[session_id, "Όνομα"]]),
          give: async (_id: string, words: string) => {
            given.push(words);
            return { name: words };
          },
          take: async () => {},
        },
      },
    });
    const owner = await Browser.signIn(server);
    const phone = await phoneOf(server, owner, false);
    const listed = await phone.read<{ sessions: { session_id: string; name: string | null }[] }>(
      "/sessions",
    );
    expect(listed.sessions.find((one) => one.session_id === session_id)?.name).toBe("Όνομα");
    const refused = await phone.ask("PUT", `/sessions/${session_id}/name`, { name: "Άλλο" });
    expect(refused.status).toBeGreaterThanOrEqual(400);
    expect(given).toEqual([]);
  }, 60_000);
});
