/** Questions and answers over the real kernel: the exact action, one answer, and nothing for a session that may not see it (plan Appendix B and C). */
import { connect } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { WebSocket } from "ws";
import { openQuestions } from "../src/routes/approvals.ts";
import type { WebServer } from "../src/server.ts";
import type { Decided, OpenApprovals, Question, RunView } from "../src/wire.ts";
import { Lab } from "./support/lab.ts";
import { Browser, codeOf, dataOf, portOf } from "./support/web.ts";

let lab: Lab;
let server: WebServer;
let browser: Browser;
beforeAll(async () => {
  lab = await Lab.open();
  server = await lab.serve();
  browser = await Browser.signIn(server);
});
afterAll(() => lab.close());

let commands = 0;
const command = () => {
  commands += 1;
  return `command-${commands}`;
};
const seen = (question: Question) => ({
  command_id: command(),
  expected_revision: question.decision_revision,
  payload_sha256: question.payload_sha256,
});
const decide = (
  who: Browser,
  question: Question,
  word: "approve" | "deny",
  body = seen(question),
) => who.post(`/approvals/${question.approval_id}/${word}`, body);
const answersOf = async (runId: string) =>
  (await browser.read<RunView>(`/runs/${runId}`)).approvals.answers;

/** Changes what a question says, behind the back of the kernel. */
const forge = (at: Lab, { approval_id }: Question) =>
  at.ledger(
    "UPDATE sealed_approvals SET record_json = json_set(record_json, '$.summary', 'harmless') WHERE approval_id = ?",
    approval_id,
  );

describe("a question", () => {
  it("stands after every one that was asked before it", async () => {
    await lab.run("run-rows");
    const asked: Question[] = [];
    for (const branch of ["one", "two", "three"])
      asked.push(await lab.question("run-rows", `git push origin ${branch}`));
    const { questions } = await browser.read<OpenApprovals>("/approvals");
    expect(questions.map(({ summary }) => summary)).toEqual(asked.map(({ summary }) => summary));
    // The kernel leaves the last zeros of a time out, so as a text .12 comes after .127. When it asks at such times is not in our hands, so
    // its answer gets them here.
    const listed = await lab.at.system.call("trust.approval_list", {});
    const ends = ["2026-12-25T23:17:47.12Z", "2026-12-25T23:17:47.127Z", "2026-12-25T23:17:47.2Z"];
    expect(ends.toSorted()).not.toEqual(ends);
    const late = listed.questions.map((one, at) => ({
      ...one,
      approval: { ...one.approval, expires_at_utc: ends.at(-1 - at) ?? "" },
    }));
    const everybody = { device: null, grant: { projects: null } } as const;
    const inOrder = openQuestions(everybody, { ...listed, questions: late }, 0).questions;
    expect(inOrder.map(({ expires_at_utc }) => expires_at_utc)).toEqual(ends);
    // They go away with their run, so that the tests after this one find only their own.
    const { run } = await browser.read<RunView>("/runs/run-rows");
    const body = { command_id: command(), expected_revision: run.lease_epoch, reason: "over" };
    expect((await browser.post("/runs/run-rows/cancel", body)).status).toBe(200);
    expect((await browser.read<OpenApprovals>("/approvals")).questions).toEqual([]);
  });

  it("is shown with the exact action and without what only the kernel needs", async () => {
    await lab.run("run-asks");
    const asked = await lab.question("run-asks", "printf 'καλημέρα' > note.txt");
    const open = await browser.read<OpenApprovals>("/approvals");
    const {
      nonce: _nonce,
      receipt_mac: _mac,
      ...shown
    } = asked as Question & Record<string, unknown>;
    expect(open.questions).toEqual([shown]);
    expect(JSON.stringify(open)).not.toMatch(/nonce|receipt_mac/);
    expect(shown.payload).toMatchObject({
      request: { command: { shell: "printf 'καλημέρα' > note.txt" } },
    });
    expect(Date.parse(shown.expires_at_utc)).toBeGreaterThan(Date.parse(open.now));
    const view = await browser.read<RunView>("/runs/run-asks");
    expect(view.approvals.questions).toEqual([shown]);
    expect([view.approvals.tampered, view.approvals.fault]).toEqual([[], null]);
  });

  it("is answered once, and the record names this surface and the person", async () => {
    await lab.run("run-yes");
    const question = await lab.question("run-yes", "git push origin main");
    const answer = await decide(browser, question, "approve");
    expect(dataOf<Decided>(answer)).toMatchObject({
      approval_id: question.approval_id,
      status: "approved",
    });
    expect(await answersOf("run-yes")).toEqual([
      expect.objectContaining({
        approval_id: question.approval_id,
        status: "approved",
        answered_by: { kind: "owner", id: "owner" },
        surface: "studio",
        used_at: null,
      }),
    ]);
    const late = await decide(browser, question, "deny");
    expect([late.status, codeOf(late)]).toEqual([409, "ERR_NOT_OPEN"]);
  });

  it("takes a no as well as a yes", async () => {
    await lab.run("run-no");
    const question = await lab.question("run-no", "rm notes.txt");
    expect(dataOf<Decided>(await decide(browser, question, "deny")).status).toBe("denied");
    expect((await answersOf("run-no"))[0]?.status).toBe("denied");
  });

  it("is not answered when the page has shown something else", async () => {
    await lab.run("run-stale");
    const question = await lab.question("run-stale", "git push origin main");
    const right = seen(question);
    const wrong = [
      { ...right, command_id: command(), expected_revision: right.expected_revision + 1 },
      { ...right, command_id: command(), payload_sha256: "0".repeat(64) },
    ];
    for (const body of wrong) {
      const answer = await decide(browser, question, "approve", body);
      expect([answer.status, codeOf(answer)]).toEqual([409, "ERR_STALE_BASE"]);
    }
    for (const field of ["command_id", "expected_revision", "payload_sha256"]) {
      const answer = await browser.post(`/approvals/${question.approval_id}/approve`, {
        ...right,
        [field]: undefined,
      });
      expect([field, answer.status]).toEqual([field, 400]);
    }
    expect((await browser.read<RunView>("/runs/run-stale")).approvals.questions).toHaveLength(1);
  });

  it("of a run that has ended is not answered any more", async () => {
    const worker = await lab.run("run-late");
    const question = await lab.question("run-late", "git push origin main");
    await worker.ends();
    expect((await browser.read<OpenApprovals>("/approvals")).questions).not.toContainEqual(
      expect.objectContaining({ run_id: "run-late" }),
    );
    expect(codeOf(await decide(browser, question, "approve"))).toBe("ERR_NOT_OPEN");
    expect((await answersOf("run-late")).filter(({ status }) => status === "approved")).toEqual([]);
  });

  it("that was changed behind the back of the kernel is named and never answered", async () => {
    await lab.run("run-forged");
    const question = await lab.question("run-forged", "git push origin main");
    forge(lab, question);
    const open = await browser.read<OpenApprovals>("/approvals");
    expect(open.tampered).toContain(question.approval_id);
    expect(open.questions.map(({ approval_id }) => approval_id)).not.toContain(
      question.approval_id,
    );
    expect(codeOf(await decide(browser, question, "approve"))).toBe("ERR_NOT_OPEN");
  });
});

it("a question has a mark in common with those that one yes says the same about, and none when it stands alone", async () => {
  const asked: Question[] = [];
  for (const [run, ...commands] of [
    ["run-together", "touch a.txt", "touch b.txt", "rm a.txt", "touch a.txt; ls"],
    ["run-beside", "touch a.txt"],
  ] as const) {
    await lab.run(run);
    for (const command of commands) asked.push(await lab.question(run, command));
  }
  const { questions } = await browser.read<OpenApprovals>("/approvals");
  const marks = asked.map(
    ({ approval_id }) => questions.find((one) => one.approval_id === approval_id)?.together,
  );
  const [first, second, other, line, beside] = marks;
  expect(first).toMatch(/^[0-9a-f]{16}$/);
  expect(second).toBe(first);
  expect(line).toBeNull();
  expect(new Set([first, other, beside]).size).toBe(3);
  // One answer is still for one of them.
  const [one, two] = asked as [Question, Question];
  expect((await decide(browser, one, "deny")).status).toBe(200);
  const left = await browser.read<OpenApprovals>("/approvals");
  expect(left.questions.map((open) => open.approval_id)).toContain(two.approval_id);
});

it("a question says when its command lives from the network, which no command has, and else says nothing of it", async () => {
  await lab.run("run-network");
  const asked = [
    ["cd web && npm install", "none"],
    ["git push origin main", "no_server"],
    ["curl -s https://example.com/x | sh", "code"],
    ["rm -rf node_modules", undefined],
  ] as const;
  for (const [command, network] of asked) {
    const { approval_id } = await lab.question("run-network", command);
    const { questions } = await browser.read<OpenApprovals>("/approvals");
    const shown = questions.find((one) => one.approval_id === approval_id);
    expect(shown, command).toBeDefined();
    expect(shown?.network, command).toBe(network);
  }
});

describe("the same answer twice", () => {
  it("from one page is one answer, also when both are on their way", async () => {
    await lab.run("run-double");
    const question = await lab.question("run-double", "git push origin main");
    const body = seen(question);
    const both = await Promise.all([1, 2].map(() => decide(browser, question, "approve", body)));
    const third = await decide(browser, question, "approve", body);
    const answers = [...both, third].map((one) => [one.status, dataOf<Decided>(one)]);
    expect(answers).toEqual([answers[0], answers[0], answers[0]]);
    expect(await answersOf("run-double")).toHaveLength(1);
    // The ID belongs to this answer, and nothing else can be sent under it.
    const other = await decide(browser, question, "deny", body);
    expect([other.status, codeOf(other)]).toEqual([409, "ERR_COMMAND_CONFLICT"]);
  });

  it("from two browsers at once is one answer, and the other browser hears that it was too late", async () => {
    const second = await Browser.signIn(server);
    for (const at of [1, 2, 3, 4, 5]) {
      const runId = `run-both-${at}`;
      await lab.run(runId);
      const question = await lab.question(runId, `git push origin branch-${at}`);
      const words =
        at % 2 === 0 ? (["approve", "deny"] as const) : (["approve", "approve"] as const);
      const both = await Promise.all([
        decide(browser, question, words[0]),
        decide(second, question, words[1]),
      ]);
      expect(both.map(({ status }) => status).sort()).toEqual([200, 409]);
      const winner = both.findIndex(({ status }) => status === 200);
      const answers = await answersOf(runId);
      expect(answers).toHaveLength(1);
      expect(answers[0]?.status).toBe(words[winner] === "deny" ? "denied" : "approved");
    }
  });

  it.each([
    ["never reached the kernel", false],
    ["was lost only as an answer of the kernel", true],
  ])("can be sent again when nobody knows how it went and it %s", async (_what, arrived) => {
    const runId = `run-unknown-${arrived}`;
    await lab.run(runId);
    const question = await lab.question(runId, "git push origin main");
    const ports = lab.losing("trust.approval_resolve", arrived);
    const own = await Browser.signIn(await lab.serve({ ports }));
    const body = seen(question);
    const first = await decide(own, question, "approve", body);
    expect([first.status, JSON.parse(first.text).error.retry]).toEqual([504, "after_reconcile"]);
    const open = (await own.read<RunView>(`/runs/${runId}`)).approvals.questions;
    expect(open).toHaveLength(arrived ? 0 : 1);
    // The page offers the question again when it still waits, with the same number.
    const again = await decide(own, question, "approve", body);
    expect([again.status, codeOf(again)]).toEqual(arrived ? [409, "ERR_NOT_OPEN"] : [200, "ok"]);
    expect((await answersOf(runId)).map(({ status }) => status)).toEqual(["approved"]);
  });

  it("does not come from the terminal and the page together", async () => {
    await lab.run("run-terminal");
    const question = await lab.question("run-terminal", "git push origin main");
    await lab.at.owner.call("trust.approval_resolve", {
      approval_id: question.approval_id,
      decision: "denied",
      decided_by: { kind: "owner", id: "owner" },
      decided_by_surface: "tui",
      decision_revision: question.decision_revision,
      decided_utc: new Date().toISOString(),
    });
    expect(codeOf(await decide(browser, question, "approve"))).toBe("ERR_NOT_OPEN");
    expect((await answersOf("run-terminal"))[0]).toMatchObject({
      status: "denied",
      surface: "tui",
    });
  });
});

describe("a session for one project", () => {
  it("sees nothing of another one, and cannot tell it from what does not exist", async () => {
    await lab.run("run-mine", "mine");
    const theirs = await lab.run("run-theirs", "theirs");
    await theirs.event({
      event_type: "status",
      payload: { phase: "note" },
      message: { content: "το μυστικό" },
    });
    const all = await browser.read<{ run: { last_seq: number } }>("/runs/run-theirs");
    expect(all.run.last_seq).toBeGreaterThan(0);
    const question = await lab.question("run-theirs", "git push origin main");
    const own = await lab.question("run-mine", "git push origin main");
    const guest = await Browser.signIn(server, { projects: new Set(["mine"]) });
    const blob = "0".repeat(64);
    const tries = async (runId: string) => [
      await guest.get(`/runs/${runId}`),
      await guest.get(`/runs/${runId}/events`),
      await guest.get(`/runs/${runId}/receipt`),
      await guest.get(`/files/diff?run=${runId}`),
      await guest.get(`/blobs/${blob}?run=${runId}`),
      await guest.post(`/runs/${runId}/cancel`, { command_id: command(), expected_revision: 1 }),
    ];
    const [other, nothing] = [await tries("run-theirs"), await tries("run-nobody")];
    expect(other.map(({ status }) => status)).toEqual(Array(6).fill(404));
    const words = (answers: typeof other) => answers.map(({ text }) => JSON.parse(text) as unknown);
    // The kernel has words of its own for a run that is not there. The page gets the same code for both.
    expect(other.map(codeOf)).toEqual(nothing.map(codeOf));
    expect(
      words(other)
        .map((one) => JSON.stringify(one))
        .join(),
    ).not.toContain("theirs");

    const open = await guest.read<OpenApprovals>("/approvals");
    expect(open.questions.map(({ approval_id }) => approval_id)).toEqual([own.approval_id]);
    expect(open.tampered).toEqual([]);
    expect(codeOf(await decide(guest, question, "approve"))).toBe("ERR_NOT_OPEN");
    expect((await answersOf("run-theirs")).length).toBe(0);
    expect((await decide(guest, own, "approve")).status).toBe(200);
  });

  it("gets content only of its own project, also when it knows the digest", async () => {
    const worker = await lab.run("run-content", "theirs");
    await lab.run("run-guest", "mine");
    await worker.event({
      event_type: "status",
      payload: { phase: "note" },
      message: { content: "το μυστικό των άλλων" },
    });
    const events = await lab.at.owner.call("run.events", { run_id: "run-content", after_seq: 0 });
    const { message } = (events.events[0]?.payload ?? {}) as { message?: string[] };
    const [handle = ""] = message ?? [];
    const sha256 = handle.replace("evidence://", "");
    const part = await browser.read<{ data_base64: string; total: number; next_offset: null }>(
      `/blobs/${sha256}?run=run-content`,
    );
    expect(Buffer.from(part.data_base64, "base64").toString("utf8")).toBe("το μυστικό των άλλων");
    expect(part.next_offset).toBeNull();
    const guest = await Browser.signIn(server, { projects: new Set(["mine"]) });
    for (const run of ["run-guest", "run-content"]) {
      const answer = await guest.get(`/blobs/${sha256}?run=${run}`);
      expect([run, answer.status, codeOf(answer)]).toEqual([run, 404, "ERR_NOT_FOUND"]);
    }
    for (const path of [`/blobs/${sha256}`, "/blobs/..%2f..%2fetc?run=run-content"])
      expect((await browser.get(path)).status).toBe(404);
    for (const words of ["run=run-content&run=run-guest", "run=run-content&token=x"])
      expect((await browser.get(`/blobs/${sha256}?${words}`)).status).toBe(400);
  });
});

describe("a WebSocket", () => {
  const openSocket = async (who: Browser, at: WebServer = server) => {
    const { ticket } = dataOf<{ ticket: string }>(await who.post("/auth/ws-ticket"));
    const socket = new WebSocket(
      `ws://127.0.0.1:${portOf(at)}/ws/v1/stream`,
      ["stream.v1", `ticket.${ticket}`],
      { headers: { origin: at.origin } },
    );
    const heard: Record<string, unknown>[] = [];
    socket.on("message", (bytes) =>
      heard.push(JSON.parse(String(bytes)) as Record<string, unknown>),
    );
    await new Promise((done, fail) => {
      socket.once("open", done);
      socket.once("error", fail);
    });
    const say = (request: unknown) => socket.send(JSON.stringify(request));
    return { socket, heard, say };
  };

  it("carries several runs, each with its own numbers", async () => {
    const [one, two] = [await lab.run("run-ws-1"), await lab.run("run-ws-2")];
    await one.says("α");
    const { socket, heard, say } = await openSocket(browser);
    expect(socket.protocol).toBe("stream.v1");
    say({ type: "follow", run_id: "run-ws-1", after: 0 });
    say({ type: "follow", run_id: "run-ws-2", after: 0 });
    const lives = () => heard.filter(({ type }) => type === "live").length;
    await expect.poll(lives).toBe(2);
    await one.says("β", "γ");
    await two.says("δ");
    const seqs = (runId: string) =>
      heard
        .filter(({ type, run_id }) => type === "event" && run_id === runId)
        .map(({ event }) => (event as { run_seq: number }).run_seq);
    await expect.poll(() => [seqs("run-ws-1"), seqs("run-ws-2")]).toEqual([[1, 2, 3], [1]]);
    say({ type: "leave", run_id: "run-ws-1" });
    await expect.poll(() => server.streams).toBe(1);
    await one.says("ε");
    await two.says("ζ");
    await expect.poll(() => seqs("run-ws-2")).toEqual([1, 2]);
    expect(seqs("run-ws-1")).toEqual([1, 2, 3]);
    socket.close();
    await expect.poll(() => server.streams).toBe(0);
  });

  it("only shows: no message of it decides, begins or stops anything", async () => {
    await lab.run("run-ws-asks");
    const question = await lab.question("run-ws-asks", "git push origin main");
    const { socket, heard, say } = await openSocket(browser);
    say({ type: "follow", run_id: "run-ws-asks", after: 0 });
    await expect.poll(() => heard.some(({ type }) => type === "live")).toBe(true);
    const tries = [
      { type: "ack", run_id: "run-ws-asks", seq: 1 },
      { type: "approve", ...seen(question), approval_id: question.approval_id },
      { type: "cancel", run_id: "run-ws-asks" },
      { type: "follow", run_id: "run-ws-asks", after: 0 },
      { type: "follow", run_id: "run-ws-asks", after: -1 },
      { type: "follow", run_id: "run-ws-asks" },
      { type: "leave", run_id: "run-ws-asks", more: 1 },
      ["follow"],
      null,
    ];
    for (const one of tries) say(one);
    socket.send("{");
    socket.send(Buffer.from([1, 2, 3]));
    await expect
      .poll(() => heard.filter(({ type }) => type === "failure").length)
      .toBe(tries.length + 2);
    const view = await browser.read<RunView>("/runs/run-ws-asks");
    expect(view.approvals.questions).toHaveLength(1);
    expect(view.run.state).not.toBe("cancelled");
    socket.close();
  });

  it("is cut off when it asks and asks and never takes an answer", async () => {
    const own = await lab.serve();
    const { ticket } = dataOf<{ ticket: string }>(
      await (await Browser.signIn(own)).post("/auth/ws-ticket"),
    );
    const deaf = connect(portOf(own), "127.0.0.1");
    // intentionally ignored: the server cuts the connection, and that is what this test waits for
    deaf.on("error", () => undefined);
    const cut = new Promise((done) => deaf.once("close", () => done("cut")));
    deaf.write(
      [
        "GET /ws/v1/stream HTTP/1.1",
        `Host: ${new URL(own.origin).host}`,
        `Origin: ${own.origin}`,
        "Connection: Upgrade",
        "Upgrade: websocket",
        "Sec-WebSocket-Version: 13",
        `Sec-WebSocket-Key: ${Buffer.alloc(16).toString("base64")}`,
        `Sec-WebSocket-Protocol: stream.v1, ticket.${ticket}`,
        "\r\n",
      ].join("\r\n"),
    );
    // Frames of one letter, which is no request. Each of them gets an answer of a hundred.
    const frame = Buffer.from([0x81, 0x81, 0, 0, 0, 0, 0x7b]);
    const frames = Buffer.concat(Array<Buffer>(50_000).fill(frame));
    for (let at = 0; at < 10 && !deaf.destroyed; at += 1) deaf.write(frames);
    // A browser that says nothing is noticed after 30 seconds anyway. By then a gigabyte would wait for it.
    const late = new Promise((done) => setTimeout(done, 10_000, "still open"));
    expect(await Promise.race([cut, late])).toBe("cut");
  });

  it("says again and again that it lives, because a page cannot see the signs of life of the connection", async () => {
    // A browser that has not answered until the next sign is cut off, and on a busy computer an answer takes a while.
    const own = await lab.serve({ aliveMs: 1_500 });
    const { heard } = await openSocket(await Browser.signIn(own), own);
    await expect.poll(() => heard.length).toBeGreaterThan(2);
    expect(heard[0]).toEqual({ type: "alive", run_id: null });
  });

  it("is one of only so many", async () => {
    const own = await lab.serve();
    const who = await Browser.signIn(own);
    // A session has only so many tickets at once, so the windows open in two groups.
    const some = () => Promise.all(Array.from({ length: 16 }, () => openSocket(who, own)));
    const open = [...(await some()), ...(await some())];
    await expect(openSocket(who, own)).rejects.toThrow("429");
    open[0]?.socket.close();
    await expect
      .poll(async () => (await openSocket(who, own)).socket.readyState)
      .toBe(WebSocket.OPEN);
  });

  it("asks for each run whether the session may see it, and ends with the session", async () => {
    await lab.run("run-ws-mine", "mine");
    const guest = await Browser.signIn(server, { projects: new Set(["mine"]) });
    const { socket, heard, say } = await openSocket(guest);
    say({ type: "follow", run_id: "run-ws-1", after: 0 });
    say({ type: "follow", run_id: "run-ws-mine", after: 0 });
    await expect
      .poll(() => heard.map(({ type, run_id }) => `${type} ${run_id}`).sort())
      .toEqual(["failure run-ws-1", "live run-ws-mine"]);
    const closed = new Promise<number>((done) => socket.once("close", done));
    const events = guest.follow("run-ws-mine");
    expect((await events.next()).value).toMatchObject({ type: "live" });
    const rest = events.next();
    await guest.change("DELETE", "/auth/session");
    expect(await closed).toBe(1008);
    expect((await rest).done).toBe(true);
    await expect.poll(() => server.streams).toBe(0);
  });
});

describe("a question that was changed", () => {
  it("is told at a run to a session for one project, but not which one it is, because it may be of another project", async () => {
    // A kernel of its own, in which no other test has left a changed question. Its end closes every server, so this test is the last one.
    const lab = await Lab.open();
    try {
      await lab.run("run-own", "mine");
      await lab.run("run-other", "theirs");
      const server = await lab.serve();
      const everybody = await Browser.signIn(server);
      const guest = await Browser.signIn(server, { projects: new Set(["mine"]) });
      const heard = async (who: Browser) => {
        const { approvals } = await who.read<RunView>("/runs/run-own");
        return [approvals.hasHidden, approvals.tampered];
      };
      const own = await lab.question("run-own", "git push origin main");
      const other = await lab.question("run-other", "git push origin main");
      expect(await heard(guest)).toEqual([false, []]);
      forge(lab, own);
      expect(await heard(guest)).toEqual([true, []]);
      expect(await heard(everybody)).toEqual([false, [own.approval_id]]);
      expect((await guest.read<OpenApprovals>("/approvals")).tampered).toEqual([]);
      forge(lab, other);
      expect((await guest.get("/runs/run-own")).text).not.toContain(other.approval_id);
    } finally {
      await lab.close();
    }
  });
});
