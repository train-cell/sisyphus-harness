/**
 * What the page of a paired phone gets from the server beside the shared routes (plan H13, H15 "Mobile"): how the phone stands to the
 * questions, one look at the status, and the words of a recording; and what somebody gets who has found the phone in the street. The kernel
 * is real, and the phone speaks HTTPS with the home listener.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { WebServer } from "../src/server.ts";
import { TABLE } from "../src/table.ts";
import type {
  ChangeCard,
  Heard,
  PhoneStatus,
  QuestionList,
  RunView,
  SessionView,
  Spoken,
} from "../src/wire.ts";
import { Phone, type TestCertificate, testCertificate, typeWords } from "./support/home.ts";
import { Lab } from "./support/lab.ts";
import { Browser, codeOf, dataOf } from "./support/web.ts";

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
let commands = 0;
const command = () => ({ command_id: `cmd-phone-page-${++commands}` });
async function phoneOf(server: WebServer, owner: Browser, acts_for_owner: boolean): Promise<Phone> {
  const { words } = dataOf<{ words: string }>(
    await owner.post("/devices/pair", { acts_for_owner }),
  );
  const paired = await typeWords(server, certificate, words);
  expect(paired.status, paired.text).toBe(201);
  return new Phone(server, certificate, paired);
}
const listOf = (phone: Phone) => phone.read<QuestionList>("/approvals");
const answerTo = (question: { decision_revision: number; payload_sha256: string }) => ({
  ...{ ...command(), expected_revision: question.decision_revision },
  payload_sha256: question.payload_sha256,
});

describe("how a phone stands to the questions", () => {
  it("the events of a run say to a phone that the run has asked, and neither what nor the code of the question", async () => {
    const server = await lab.serve(atHome());
    const owner = await Browser.signIn(server);
    const worker = await lab.run("run-page-told");
    const phones = [await phoneOf(server, owner, false), await phoneOf(server, owner, true)];
    // The push is for the owner alone, so neither phone gets it in its list of questions. Its event has to be as silent.
    const question = await lab.question("run-page-told", "git push origin told-branch");
    const { approval_id, short_code, summary } = question;
    await worker.event({
      event_type: "approval_needed",
      payload: { approval_id, short_code, summary, reason: "it leaves told-branch" },
    });
    await worker.says("after the question");
    for (const phone of phones) {
      for (const stream of [
        await phone.open("/runs/run-page-told/events"),
        await phone.follow("run-page-told"),
      ]) {
        await expect.poll(() => stream.text(), { timeout: 10_000 }).toContain("after the question");
        expect(stream.text()).toContain(approval_id);
        expect(stream.text()).not.toMatch(/git push|told-branch/);
        expect(stream.text()).not.toContain(short_code);
        stream.close();
      }
      const run = (await phone.ask("GET", "/runs/run-page-told")).text;
      expect(run).not.toMatch(/git push|told-branch/);
      expect(run).not.toContain(short_code);
    }
    // The page of this computer is no phone: it gets the question whole.
    for await (const message of owner.follow("run-page-told")) {
      if (message.type !== "event" || message.event.event_type !== "approval_needed") continue;
      expect(message.event.payload).toMatchObject({ short_code, summary });
      break;
    }
    // The next tests count the open questions, and the kernel has only so many clients.
    await worker.ends();
    worker.leaves();
    await server.close();
  }, 60_000);

  it("a phone that only reads hears how many wait at the computer and no word of them, and one that may answer hears which it cannot", async () => {
    const server = await lab.serve(atHome());
    const owner = await Browser.signIn(server);
    const [reader, acting] = [
      await phoneOf(server, owner, false),
      await phoneOf(server, owner, true),
    ];
    await lab.run("run-page-count");
    await lab.question("run-page-count", "touch counted-note.txt");
    await lab.run("run-page-push");
    await lab.question("run-page-push", "git push origin main");

    const seen = await reader.ask("GET", "/approvals");
    expect(dataOf<QuestionList>(seen)).toMatchObject({
      questions: [],
      phone: { acts: false, at_computer: 2, hidden: [], jobs: [] },
    });
    expect(seen.text).not.toMatch(/counted-note|git push|run-page/);

    const list = await listOf(acting);
    expect(list.questions.map(({ run_id }) => run_id)).toEqual(["run-page-count"]);
    // The push belongs to the owner alone: the phone hears that there is one more, and not what it is.
    expect(list.phone).toEqual({ acts: true, at_computer: 1, hidden: [], jobs: [] });
    expect(JSON.stringify(list)).not.toMatch(/git push|run-page-push/);
    // The page of this computer is no phone.
    expect((await owner.read<QuestionList>("/approvals")).phone).toBeNull();
  }, 60_000);

  it("the session says whether the phone may act, and says it anew when the owner takes that back", async () => {
    const server = await lab.serve(atHome());
    const owner = await Browser.signIn(server);
    const [reader, acting] = [
      await phoneOf(server, owner, false),
      await phoneOf(server, owner, true),
    ];
    const actsOf = async (phone: Phone) =>
      (await phone.read<SessionView>("/auth/session")).phone?.acts;
    expect([await actsOf(reader), await actsOf(acting)]).toEqual([false, true]);
    await lab.at.owner.call("trust.device_pair", { device_id: acting.id, acts_for_owner: false });
    expect(await actsOf(acting)).toBe(false);
    expect((await listOf(acting)).phone?.acts).toBe(false);
    expect((await owner.read<SessionView>("/auth/session")).phone).toBeNull();
  }, 60_000);

  it("a question with a hidden secret is named, takes no yes from the phone, and takes its no", async () => {
    const server = await lab.serve(atHome());
    const acting = await phoneOf(server, await Browser.signIn(server), true);
    await lab.run("run-page-secret");
    // The kernel writes down no command with a secret in it. What a run asked before the owner has stored the same words is there already.
    const later = "kept-after-the-question-5520";
    const { approval_id } = await lab.question("run-page-secret", `touch note-${later}.txt`);
    expect((await listOf(acting)).phone?.hidden).toEqual([]);
    await lab.at.owner.call("trust.secret_set", { name: "later", value: later });
    const list = await listOf(acting);
    expect(list.phone?.hidden).toEqual([approval_id]);
    expect(JSON.stringify(list)).not.toContain(later);
    const question = list.questions.find((one) => one.approval_id === approval_id);
    if (question === undefined) throw new Error("the phone sees its question");
    const yes = await acting.ask("POST", `/approvals/${approval_id}/approve`, answerTo(question));
    expect([yes.status, codeOf(yes)]).toEqual([403, "ERR_NEEDS_TERMINAL"]);
    const no = await acting.ask("POST", `/approvals/${approval_id}/deny`, answerTo(question));
    expect(no.status, no.text).toBe(200);
  }, 60_000);

  it("a question that is no change of the harness has no lines to show", async () => {
    // stands in: the command line, which reads a change out of the store. No change is asked about here, so nobody may call it.
    const never = () => Promise.reject(new Error("nobody asks for a change here"));
    const ports = { ...lab.ports, review: { present: never, diff: never } };
    const server = await lab.serve({ ...atHome(), ports });
    const acting = await phoneOf(server, await Browser.signIn(server), true);
    await lab.run("run-page-plain");
    const { approval_id } = await lab.question("run-page-plain", "touch plain-note.txt");
    const card = await acting.ask("GET", `/approvals/${approval_id}/change`);
    expect(card.status).toBe(404);
    expect(() => dataOf<ChangeCard>(card)).toThrow();
  }, 60_000);
});

describe("a message from the phone", () => {
  it("goes on in the mode of the conversation: a phone names no mode, and one that it names begins nothing", async () => {
    const wishes: object[] = [];
    // stands in: the terminal that begins the run of a message. It keeps what it was asked for.
    const continueRun = async (wish: { session_id: string; goal: string }) => {
      wishes.push(wish);
      return { run_id: `run-page-said-${wishes.length}`, session_id: wish.session_id };
    };
    const project = { id: "demo", name: "demo", branch: async () => "main" };
    const server = await lab.serve({ ...atHome(), ports: { ...lab.ports, project, continueRun } });
    const owner = await Browser.signIn(server);
    const acting = await phoneOf(server, owner, true);
    await lab.run("run-page-mode");
    const { session_id } = (await owner.read<RunView>("/runs/run-page-mode")).run;
    const say = (more: object) =>
      acting.ask("POST", `/sessions/${session_id}/messages`, { ...command(), text: "Go", ...more });
    for (const mode of ["ask", "accept_edits", "worktree", "plan"]) {
      const refused = await say({ mode });
      expect([refused.status, codeOf(refused)], mode).toEqual([403, "ERR_DENIED"]);
    }
    expect(wishes).toEqual([]);
    expect((await say({})).status).toBe(201);
    expect(wishes).toEqual([{ session_id, goal: "Go" }]);
  }, 60_000);
});

describe("the status of the phone", () => {
  it("has what its page shows and nothing else: no reason of the owner, no goal, no path", async () => {
    // stands in: the setup of the person, which the command line reads: the model servers of this computer, and the channel.
    const site = {
      answeringModels: async () => ({
        ports: [11434],
        servers: [
          { port: 11434, needs_key: false, models: ["qwen3-coder", "gemma3"] },
          { port: 8080, needs_key: false, models: ["gemma3"] },
        ],
      }),
      channelState: async () => "waiting" as const,
    } as unknown as NonNullable<Lab["ports"]["site"]>;
    const server = await lab.serve({ ...atHome(), ports: { ...lab.ports, site } });
    const owner = await Browser.signIn(server);
    const reader = await phoneOf(server, owner, false);
    const until_utc = new Date(Date.now() + 3_600_000).toISOString();
    const away = { ...command(), enabled: true, until_utc, reason: "At the doctor in Patras" };
    expect((await owner.post("/away", away)).status).toBe(200);
    const answer = await reader.ask("GET", "/mobile/status");
    const status = dataOf<PhoneStatus>(answer);
    expect(Object.keys(status).sort()).toEqual(
      ["away", "channel", "jobs", "loaded", "machine", "models", "program", "switches"].sort(),
    );
    expect(status.away?.is_on).toBe(true);
    expect(Object.keys(status.away ?? {}).sort()).toEqual([
      "is_on",
      "keeps_awake",
      "may_run",
      "until_utc",
    ]);
    expect(answer.text).not.toContain("Patras");
    expect(status.models).toEqual(["gemma3", "qwen3-coder"]);
    expect(status.channel).toBe("waiting");
    expect(status.jobs).toEqual({ next: [], more: false });
    expect(Object.keys(status.machine ?? {}).sort()).toEqual([
      "gpu_busy_percent",
      "memory_free_percent",
      "memory_total_bytes",
    ]);
    expect(status.switches).toEqual({ evolution_enabled: false, growth_enabled: false });
  }, 60_000);

  it("a part that cannot be read is null, and the other parts are still said", async () => {
    const server = await lab.serve(atHome());
    const reader = await phoneOf(server, await Browser.signIn(server), false);
    // This server was given no setup of the person, so nobody can ask for the models and for the channel.
    const status = await reader.read<PhoneStatus>("/mobile/status");
    expect([status.models, status.channel]).toEqual([null, null]);
    expect(status.switches).not.toBeNull();
    expect(status.machine).not.toBeNull();
  }, 60_000);
});

describe("a recording of the phone", () => {
  const sound = Buffer.from("RIFF a short recording WAVE").toString("base64");
  const served = async (hear: (bytes: Uint8Array) => Promise<Heard>) => {
    // stands in: the voice program of this computer, which needs a model that the owner downloads.
    const site = { hear } as unknown as NonNullable<Lab["ports"]["site"]>;
    const server = await lab.serve({ ...atHome(), ports: { ...lab.ports, site } });
    return { server, owner: await Browser.signIn(server) };
  };
  const heard: Heard = { kind: "heard", text: "Τρέξε τα τεστ", language: "el", seconds: 2 };

  it("comes back as words from a phone that may act, and a phone that only reads gives this computer no work", async () => {
    const got: string[] = [];
    const { server, owner } = await served(async (bytes) => {
      got.push(Buffer.from(bytes).toString("utf8"));
      return heard;
    });
    const [reader, acting] = [
      await phoneOf(server, owner, false),
      await phoneOf(server, owner, true),
    ];
    const refused = await reader.ask("POST", "/voice/transcribe", { ...command(), sound });
    expect([refused.status, codeOf(refused)]).toEqual([403, "ERR_DENIED"]);
    expect(got).toEqual([]);
    const answer = await acting.ask("POST", "/voice/transcribe", { ...command(), sound });
    expect(dataOf<Heard>(answer)).toEqual(heard);
    expect(got).toEqual(["RIFF a short recording WAVE"]);
  }, 60_000);

  it("may be as large as a minute of sound, and nothing else of a phone may; more than that, and what is no base64, is refused", async () => {
    let size = 0;
    const { server, owner } = await served(async (bytes) => {
      size = bytes.length;
      return heard;
    });
    const acting = await phoneOf(server, owner, true);
    // A minute with 22,050 samples of 16 bits a second.
    const minute = Buffer.alloc(44 + 60 * 44_100, 7);
    const wish = { ...command(), sound: minute.toString("base64") };
    const whole = await acting.ask("POST", "/voice/transcribe", wish);
    expect(whole.status, whole.text.slice(0, 200)).toBe(200);
    expect(size).toBe(minute.length);
    const more = { ...command(), sound: Buffer.alloc(3_000_000, 7).toString("base64") };
    expect((await acting.ask("POST", "/voice/transcribe", more)).status).toBe(413);
    for (const wrong of ["data:audio/wav;base64,AAAA", "AAA", "ήχος", "AAAA\nAAAA"]) {
      const refused = await acting.ask("POST", "/voice/transcribe", { ...command(), sound: wrong });
      expect(refused.status, wrong).toBe(400);
    }
    const long = { ...command(), expected_revision: 0, payload_sha256: "x".repeat(70_000) };
    expect((await acting.ask("POST", "/approvals/any/deny", long)).status).toBe(413);
  }, 60_000);

  it("is heard one at a time for each phone", async () => {
    let finish = () => {};
    const waits = new Promise<void>((done) => {
      finish = done;
    });
    let begun = () => {};
    const hasBegun = new Promise<void>((done) => {
      begun = done;
    });
    const { server, owner } = await served(async () => {
      begun();
      await waits;
      return heard;
    });
    const acting = await phoneOf(server, owner, true);
    const first = acting.ask("POST", "/voice/transcribe", { ...command(), sound });
    await hasBegun;
    const second = await acting.ask("POST", "/voice/transcribe", { ...command(), sound });
    expect([second.status, codeOf(second)]).toEqual([429, "ERR_TOO_MANY"]);
    finish();
    expect((await first).status).toBe(200);
    const third = await acting.ask("POST", "/voice/transcribe", { ...command(), sound });
    expect(third.status).toBe(200);
  }, 60_000);
});

describe("an answer read aloud on the phone", () => {
  it("is for a phone that may act, comes one at a time, and says why there is no sound", async () => {
    const asked: string[] = [];
    let finish = () => {};
    const waits = new Promise<void>((done) => {
      finish = done;
    });
    // stands in: the voice program of this computer, which needs a voice that the owner downloads.
    const site = {
      say: async (text: string, form: string): Promise<Spoken> => {
        asked.push(`${form} ${text}`);
        if (text === "μακρύ") await waits;
        return { kind: "text", code: "ERR_SPEECH_NONE" };
      },
    } as unknown as NonNullable<Lab["ports"]["site"]>;
    const server = await lab.serve({ ...atHome(), ports: { ...lab.ports, site } });
    const owner = await Browser.signIn(server);
    const reader = await phoneOf(server, owner, false);
    const acting = await phoneOf(server, owner, true);
    const speak = (phone: Phone, text: string) =>
      phone.ask("POST", "/voice/speak", { ...command(), text });
    const refused = await speak(reader, "ναι");
    expect([refused.status, codeOf(refused)]).toEqual([403, "ERR_DENIED"]);
    expect(asked).toEqual([]);
    const long = speak(acting, "μακρύ");
    await expect.poll(() => asked).toEqual(["ogg μακρύ"]);
    const second = await speak(acting, "ναι");
    expect([second.status, codeOf(second)]).toEqual([429, "ERR_TOO_MANY"]);
    finish();
    expect(dataOf<Spoken>(await long)).toEqual({ kind: "text", code: "ERR_SPEECH_NONE" });
    expect((await speak(acting, "ναι")).status).toBe(200);
    expect(asked).toEqual(["ogg μακρύ", "ogg ναι"]);
  }, 60_000);
});

describe("a phone that somebody has found", () => {
  it("opens no other row by another method, another spelling of the path, another host or another origin", async () => {
    const server = await lab.serve(atHome());
    const owner = await Browser.signIn(server);
    const phone = await phoneOf(server, owner, true);
    const other = await phoneOf(server, owner, false);
    // Rows of the person at this computer, in every way of writing them that a server could read as the same.
    const rows = ["/api/v1/devices", "/api/v1/away", "/api/v1/killswitch", "/api/v1/cron"];
    const spelled = rows.flatMap((path) => [
      path,
      `${path}/`,
      path.replace("/v1/", "//v1/"),
      path.replace("/v1/", "/v1%2F"),
      path.toUpperCase(),
      path.replace("/v1/", "/v1/runs/../"),
      path.replace("/v1/", "/v1/runs/%2e%2e/"),
      `/m/..${path}`,
      `/m/%2e%2e${path}`,
    ]);
    for (const method of ["GET", "HEAD", "OPTIONS", "POST", "PUT", "DELETE", "PATCH"])
      for (const path of spelled) {
        const answer = await phone.raw(method, path);
        expect(answer.status, `${method} ${path}`).toBeGreaterThanOrEqual(400);
        expect(answer.text, `${method} ${path}`).not.toContain(other.id);
      }
    // The page of the Studio is not there either, however its address is written.
    // An address that a reader could take for another one is refused as it is written; every other one is not there.
    for (const path of [
      "/",
      "/index.html",
      "/m/../index.html",
      "/m/%2e%2e/index.html",
      "//m/",
      "/M/",
    ])
      expect((await phone.raw("GET", path)).status, path).toBe(/%2e|^\/\//.test(path) ? 400 : 404);
    const home = new URL(server.homeOrigin ?? "");
    for (const changed of [
      { origin: "https://evil.example" },
      // The right address with another scheme, and with another port.
      { origin: `http://${home.host}` },
      { origin: `https://${home.hostname}:${Number(home.port) + 1}` },
      { host: `${home.hostname}:${Number(home.port) + 1}` },
      { origin: server.origin },
      { origin: "null" },
      { host: "evil.example" },
      { host: new URL(server.origin).host },
      { "x-csrf-token": "" },
      { cookie: "" },
    ]) {
      const wish = JSON.stringify({ ...command(), expected_revision: 0, payload_sha256: "0" });
      const answer = await phone.raw("POST", "/api/v1/approvals/any/deny", changed, wish);
      expect(answer.status, JSON.stringify(changed)).toBeGreaterThanOrEqual(400);
      expect(["ERR_NOT_OPEN", "none"], JSON.stringify(changed)).not.toContain(codeOf(answer));
    }
  }, 60_000);

  it("each row of a phone asks for the session of this phone and for the word of its page, and an invented ID says nothing", async () => {
    const server = await lab.serve(atHome());
    const owner = await Browser.signIn(server);
    const phone = await phoneOf(server, owner, true);
    const rows = TABLE.filter((entry) => entry.mobile && entry.who !== "public");
    expect(rows.length).toBeGreaterThan(10);
    for (const { method, path } of rows) {
      const at = path.replace(/:\w+/g, "nobody-knows-it");
      const body = method === "GET" ? undefined : "{}";
      const without = await phone.raw(method, at, { cookie: "" }, body);
      expect([without.status, codeOf(without)], `${method} ${path}`).toEqual([401, "ERR_SESSION"]);
      // A window without the word of the page reads nothing and changes nothing, although the browser shows its cookie.
      const unsaid = await phone.raw(method, at, { "x-csrf-token": "x" }, body);
      const refusal = method === "GET" ? [401, "ERR_SESSION"] : [403, "ERR_CSRF"];
      expect([unsaid.status, codeOf(unsaid)], `${method} ${path}`).toEqual(refusal);
      if (path.includes(":id"))
        expect((await phone.raw(method, at, {}, body)).status, `${method} ${path}`).toBeGreaterThan(
          399,
        );
    }
  }, 60_000);

  it("shows no path of this computer in what its page reads", async () => {
    const server = await lab.serve(atHome());
    const reader = await phoneOf(server, await Browser.signIn(server), false);
    await lab.run("run-page-paths");
    const { session_id } = await lab.at.system.call("run.get", { run_id: "run-page-paths" });
    for (const path of [
      "/auth/session",
      "/approvals",
      "/mobile/status",
      "/sessions?limit=20",
      `/runs?session_id=${session_id}&limit=10`,
      "/runs/run-page-paths",
    ]) {
      const answer = await reader.ask("GET", path);
      expect(answer.status, path).toBe(200);
      expect(answer.text, path).not.toContain(lab.root);
      expect(answer.text, path).not.toContain(lab.at.home);
    }
  }, 60_000);
});
