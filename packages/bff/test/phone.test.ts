/**
 * What a paired phone may do, and what ends it (plan Appendix C "Pairing", "Session policy"): the pairing leaves nothing behind when it
 * fails, the words go with the owner who asked for them, and a phone that was withdrawn anywhere is out everywhere. The kernel is real,
 * and the phone speaks HTTPS with the home listener.
 */
import { KernelError } from "@harness/protocol";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { proposeJob } from "../../gateways/test/whatsapp/cards.ts";
import type { WebServer } from "../src/server.ts";
import type { Capabilities, OpenApprovals, QuestionList, RunView } from "../src/wire.ts";
import {
  isDoneWithin,
  Phone,
  type TestCertificate,
  testCertificate,
  typeWords,
} from "./support/home.ts";
import { Lab } from "./support/lab.ts";
import { Browser, codeOf, dataOf, send } from "./support/web.ts";

let lab: Lab;
let certificate: TestCertificate;
beforeAll(async () => {
  lab = await Lab.open();
  certificate = testCertificate();
});
afterAll(() => lab.close());

const atHome = () => ({
  home: { address: "127.0.0.1", port: 0, cert: certificate.cert, key: certificate.key },
});
let commands = 0;
const command_id = () => `cmd-phone-${++commands}`;

const wordsFor = async (owner: Browser, wish: object = {}): Promise<string> =>
  dataOf<{ words: string }>(await owner.post("/devices/pair", wish)).words;
async function phoneOf(server: WebServer, owner: Browser, wish: object = {}): Promise<Phone> {
  const paired = await typeWords(server, certificate, await wordsFor(owner, wish));
  expect(paired.status, paired.text).toBe(201);
  return new Phone(server, certificate, paired);
}
const devices = async () => (await lab.at.owner.call("trust.device_list", {})).devices;
const yesTo = (question: { decision_revision: number; payload_sha256: string }) => ({
  ...{ command_id: command_id(), expected_revision: question.decision_revision },
  payload_sha256: question.payload_sha256,
});

describe("the pairing", () => {
  it("leaves no device in the kernel when the session of the phone cannot begin", async () => {
    // stands in: a kernel that goes away between the pairing and the first connection of the phone. The pairing itself is real.
    const openDevice = () => Promise.reject(new Error("the kernel has gone"));
    const server = await lab.serve({ ...atHome(), ports: { ...lab.ports, openDevice } });
    const owner = await Browser.signIn(server);
    const before = (await devices()).length;
    const refused = await typeWords(server, certificate, await wordsFor(owner));
    expect(refused.status).toBeGreaterThanOrEqual(500);
    expect(refused.headers["set-cookie"]).toBeUndefined();
    expect(await devices()).toHaveLength(before);
  });

  it("is not offered by a server that cannot let a phone in, and nothing is kept in the kernel", async () => {
    const { openDevice: _, ...ports } = lab.ports;
    const before = (await devices()).length;
    for (const given of [{ ...atHome(), ports }, { ports: lab.ports }]) {
      const server = await lab.serve(given);
      const owner = await Browser.signIn(server);
      const offer = await owner.post("/devices/pair", {});
      expect([offer.status, codeOf(offer)]).toEqual([501, "ERR_UNAVAILABLE"]);
      const { unavailable } = await owner.read<Capabilities>("/capabilities");
      expect(unavailable.map(({ path }) => path)).toContain("/api/v1/devices/pair/redeem");
      if (server.homeOrigin === null) continue;
      const typed = await typeWords(server, certificate, "amber amber amber amber");
      expect([typed.status, codeOf(typed)]).toEqual([501, "ERR_UNAVAILABLE"]);
    }
    expect(await devices()).toHaveLength(before);
  });

  it("happens at the home listener alone, never over plain HTTP, and the words are still good afterwards", async () => {
    const server = await lab.serve(atHome());
    const words = await wordsFor(await Browser.signIn(server));
    const plain = await send(
      server,
      "POST",
      "/api/v1/devices/pair/redeem",
      { origin: server.origin, "content-type": "application/json" },
      JSON.stringify({ words, name: "over-http" }),
    );
    expect([plain.status, codeOf(plain)]).toEqual([404, "ERR_NOT_FOUND"]);
    expect((await devices()).map(({ name }) => name)).not.toContain("over-http");
    expect((await typeWords(server, certificate, words)).status).toBe(201);
  });

  it("keeps the words when the name cannot be taken", async () => {
    const server = await lab.serve(atHome());
    const words = await wordsFor(await Browser.signIn(server));
    const nameless = await typeWords(server, certificate, words, " ");
    expect([nameless.status, codeOf(nameless)]).toEqual([400, "ERR_INVALID_REQUEST"]);
    expect((await typeWords(server, certificate, words)).status).toBe(201);
  });

  it("ends when the owner who asked for the words signs out", async () => {
    const server = await lab.serve(atHome());
    const owner = await Browser.signIn(server);
    const words = await wordsFor(owner);
    expect((await owner.change("DELETE", "/auth/session")).status).toBe(200);
    const late = await typeWords(server, certificate, words, "too-late");
    expect([late.status, codeOf(late)]).toEqual([401, "ERR_PAIRING"]);
    expect((await devices()).map(({ name }) => name)).not.toContain("too-late");
  });

  it("says nothing of an answer for the owner unless the owner does, and then the phone may answer", async () => {
    const server = await lab.serve(atHome());
    const owner = await Browser.signIn(server);
    const plain = await phoneOf(server, owner);
    const trusted = await phoneOf(server, owner, { acts_for_owner: true });
    const acts = Object.fromEntries(
      (await devices()).map(({ device_id, acts_for_owner }) => [device_id, acts_for_owner]),
    );
    expect([acts[plain.id], acts[trusted.id]]).toEqual([false, true]);
    const wrong = await owner.post("/devices/pair", { acts_for_owner: "yes" });
    expect([wrong.status, codeOf(wrong)]).toEqual([400, "ERR_INVALID_REQUEST"]);

    await lab.run("run-phone-answers");
    const question = await lab.question("run-phone-answers", "touch a");
    const path = `/approvals/${question.approval_id}/approve`;
    expect(codeOf(await plain.ask("POST", path, yesTo(question)))).toBe("ERR_NOT_OPEN");
    const yes = await trusted.ask("POST", path, yesTo(question));
    expect([yes.status, dataOf<{ status: string }>(yes).status]).toEqual([200, "approved"]);
  });
});

describe("a job that a run proposes", () => {
  it("that works has its yes at the computer, and a phone may refuse it or take a reminder", async () => {
    const server = await lab.serve(atHome());
    const phone = await phoneOf(server, await Browser.signIn(server), { acts_for_owner: true });
    const answer = async (approval_id: string, word: "approve" | "deny") => {
      const { questions } = await phone.read<OpenApprovals>("/approvals");
      const question = questions.find((one) => one.approval_id === approval_id);
      if (question === undefined) throw new Error("the phone does not see the question");
      return phone.ask("POST", `/approvals/${approval_id}/${word}`, yesTo(question));
    };
    const work = await proposeJob(lab.at, "task");
    const jobsNow = async () => (await phone.read<QuestionList>("/approvals")).phone?.jobs;
    expect(await jobsNow()).toEqual([work.approval_id]);
    const yes = await answer(work.approval_id, "approve");
    expect([yes.status, codeOf(yes)]).toEqual([403, "ERR_NEEDS_TERMINAL"]);
    expect(yes.text).toContain(`approve ${work.short_code}`);
    const no = await answer(work.approval_id, "deny");
    expect(dataOf<{ status: string }>(no).status).toBe("denied");
    const reminder = await proposeJob(lab.at, "remind");
    expect(await jobsNow()).toEqual([]);
    const taken = await answer(reminder.approval_id, "approve");
    expect(dataOf<{ status: string }>(taken).status).toBe("approved");
    expect((await lab.at.system.call("cron.list", { limit: 10 })).items).toHaveLength(1);
  });
});

describe("a session is for the listener on which it began", () => {
  it("neither the owner's session counts at the home listener nor the phone's at the other one", async () => {
    const server = await lab.serve(atHome());
    const owner = await Browser.signIn(server);
    const phone = await phoneOf(server, owner);
    const portIn = (origin: string | null) => new URL(origin ?? "").port;
    // A program can send any cookie under any name, so the name alone keeps nobody out.
    const asHome = owner.cookie.replace(portIn(server.origin), portIn(server.homeOrigin));
    const { homeSend } = await import("./support/home.ts");
    const crossed = await homeSend(server, certificate, "GET", "/api/v1/auth/session", {
      cookie: asHome,
      "x-csrf-token": owner.csrf,
    });
    expect([crossed.status, codeOf(crossed)]).toEqual([401, "ERR_SESSION"]);
    expect((await phone.ask("GET", "/auth/session")).status).toBe(200);
  });
});

describe("a phone that was withdrawn", () => {
  it("in the kernel: its next request is refused, its yes too, and its open stream ends within some seconds", async () => {
    const server = await lab.serve(atHome());
    const owner = await Browser.signIn(server);
    const [reader, answerer] = [
      await phoneOf(server, owner),
      await phoneOf(server, owner, { acts_for_owner: true }),
    ];
    await lab.run("run-withdrawn");
    const question = await lab.question("run-withdrawn", "touch b");
    const stream = await reader.open("/runs/run-withdrawn/events");
    expect(stream.status).toBe(200);
    for (const { id } of [reader, answerer])
      await lab.at.owner.call("trust.device_revoke", { device_id: id });
    const yes = await answerer.ask(
      "POST",
      `/approvals/${question.approval_id}/approve`,
      yesTo(question),
    );
    expect([yes.status, codeOf(yes)]).toEqual([401, "ERR_SESSION"]);
    // It asks for nothing more, and still the stream does not go on.
    expect(await isDoneWithin(9_000, stream.ended)).toBe(true);
    for (const path of ["/sessions", "/approvals", "/auth/session"])
      expect((await reader.ask("GET", path)).status, path).toBe(401);
  }, 30_000);

  it("in the kernel and then at the page: the page ends its session too, though the kernel does not know it any more", async () => {
    const server = await lab.serve(atHome());
    const owner = await Browser.signIn(server);
    const phone = await phoneOf(server, owner);
    await lab.run("run-withdrawn-twice");
    const stream = await phone.open("/runs/run-withdrawn-twice/events");
    await lab.at.owner.call("trust.device_revoke", { device_id: phone.id });
    const again = await owner.change("DELETE", `/devices/${phone.id}`, {
      command_id: command_id(),
    });
    expect(again.status).toBeLessThan(500);
    // At once, and not with the next look of the server at its devices.
    expect(await isDoneWithin(1_000, stream.ended)).toBe(true);
  });

  it("is told from a kernel that is away for a moment: the phone stays paired", async () => {
    const own = await Lab.open();
    try {
      const server = await own.serve(atHome());
      const phone = await phoneOf(server, await Browser.signIn(server));
      await own.crash();
      const away = await phone.ask("GET", "/sessions");
      expect(away.status).toBeGreaterThanOrEqual(500);
      await own.start();
      expect((await phone.ask("GET", "/sessions")).status).toBe(200);
    } finally {
      await own.close();
    }
  }, 60_000);
});

describe("what a phone may start", () => {
  it("a phone that only reads may not send a message, because a message starts a run", async () => {
    // stands in: the project that the sessions belong to, and the terminal that begins the run of a message.
    const project = { id: "demo", name: "demo", branch: async () => "main" };
    let began = 0;
    const continueRun = async (wish: { session_id: string; goal: string }) => {
      began += 1;
      return { run_id: `run-phone-said-${began}`, session_id: wish.session_id };
    };
    const server = await lab.serve({ ...atHome(), ports: { ...lab.ports, project, continueRun } });
    const owner = await Browser.signIn(server);
    const reader = await phoneOf(server, owner);
    const acting = await phoneOf(server, owner, { acts_for_owner: true });
    await lab.run("run-phone-reads");
    const sessionId = (await owner.read<RunView>("/runs/run-phone-reads")).run.session_id;
    const refused = await reader.ask("POST", `/sessions/${sessionId}/messages`, {
      command_id: "cmd-reader-said",
      text: "Please read the notes.",
    });
    expect(refused.status).toBe(403);
    expect(began).toBe(0);
    const sent = await acting.ask("POST", `/sessions/${sessionId}/messages`, {
      command_id: "cmd-acting-said",
      text: "Please read the notes.",
    });
    expect(sent.status).toBe(201);
    expect(began).toBe(1);
  });

  it("a phone whose mark is taken away while its session is open may not send a message", async () => {
    // stands in: the project that the sessions belong to, and the terminal that begins the run of a message.
    const project = { id: "demo", name: "demo", branch: async () => "main" };
    let began = 0;
    const continueRun = async (wish: { session_id: string; goal: string }) => {
      began += 1;
      return { run_id: `run-phone-took-${began}`, session_id: wish.session_id };
    };
    const server = await lab.serve({ ...atHome(), ports: { ...lab.ports, project, continueRun } });
    const owner = await Browser.signIn(server);
    const acting = await phoneOf(server, owner, { acts_for_owner: true });
    await lab.run("run-phone-mark");
    const sessionId = (await owner.read<RunView>("/runs/run-phone-mark")).run.session_id;
    // The owner takes the mark away with the kernel, as `devices disallow` does, while the phone's session stays open.
    await lab.at.owner.call("trust.device_pair", { device_id: acting.id, acts_for_owner: false });
    const refused = await acting.ask("POST", `/sessions/${sessionId}/messages`, {
      command_id: "cmd-taken-said",
      text: "Please read the notes.",
    });
    expect(refused.status).toBe(403);
    expect(began).toBe(0);
  });
});

describe("what a phone sees and takes", () => {
  it("a run shows it only the questions that are addressed to it", async () => {
    const server = await lab.serve(atHome());
    const owner = await Browser.signIn(server);
    const plain = await phoneOf(server, owner);
    const trusted = await phoneOf(server, owner, { acts_for_owner: true });
    await lab.run("run-two-phones");
    const { approval_id } = await lab.question("run-two-phones", "touch c");
    const asked = async (who: { read<T>(path: string): Promise<T> }) => [
      (await who.read<RunView>("/runs/run-two-phones")).approvals.questions,
      (await who.read<OpenApprovals>("/approvals")).questions.filter(
        ({ run_id }) => run_id === "run-two-phones",
      ),
    ];
    const ids = async (who: Parameters<typeof asked>[0]) =>
      (await asked(who)).map((questions) => questions.map((one) => one.approval_id));
    expect(await ids(owner)).toEqual([[approval_id], [approval_id]]);
    expect(await ids(trusted)).toEqual([[approval_id], [approval_id]]);
    expect(await ids(plain)).toEqual([[], []]);
  });

  it("its tickets have an end, and those of the owner are not among them", async () => {
    const server = await lab.serve(atHome());
    const owner = await Browser.signIn(server);
    const phone = await phoneOf(server, owner);
    const taken = await Promise.all(
      Array.from({ length: 40 }, async () => phone.ask("POST", "/auth/ws-ticket", {})),
    );
    const good = taken.filter(({ status }) => status === 201).length;
    expect(good).toBeGreaterThan(0);
    expect(good).toBeLessThan(10);
    expect(new Set(taken.filter(({ status }) => status !== 201).map(codeOf))).toEqual(
      new Set(["ERR_TOO_MANY_TICKETS"]),
    );
    expect((await owner.post("/auth/ws-ticket", {})).status).toBe(201);
  });
});

it("a session for some projects reads what the server can do, like every other one", async () => {
  const server = await lab.serve();
  const few = await Browser.signIn(server, { projects: new Set(["demo"]) });
  const said = await few.get("/capabilities");
  expect(said.status).toBe(200);
});

describe("the brake is released at this computer only", () => {
  it("a paired phone is refused the release of one model and of everybody, and the kernel keeps its brake", async () => {
    const server = await lab.serve(atHome());
    const owner = await Browser.signIn(server);
    const phone = await phoneOf(server, owner);
    const one = await phone.ask("POST", "/brake/release", {
      command_id: command_id(),
      provider_id: "lab-provider",
      model_id: "lab-model",
    });
    // The home listener serves the mobile routes only (web.ts), so a phone does not reach this route at all.
    expect([one.status, codeOf(one)]).toEqual([404, "ERR_NOT_FOUND"]);
    const all = await phone.ask("POST", "/brake/release", { command_id: command_id() });
    expect([all.status, codeOf(all)]).toEqual([404, "ERR_NOT_FOUND"]);
    const brake = await owner.read<{ models: unknown[] }>("/brake");
    expect(brake.models).toEqual([]);
  });
});

describe("the restore is made at this computer only", () => {
  it("a paired phone does not reach the restore of the last good state", async () => {
    const server = await lab.serve(atHome());
    const owner = await Browser.signIn(server);
    const phone = await phoneOf(server, owner);
    const refused = await phone.ask("POST", "/restore", {
      command_id: command_id(),
      state_id: "state-unknown-1",
      live_sha256: "a".repeat(64),
    });
    // The home listener serves the mobile routes only (web.ts), so the route is not there for a phone.
    expect([refused.status, codeOf(refused)]).toEqual([404, "ERR_NOT_FOUND"]);
  });
});

describe("the rows of the evolution lab are not served to a paired phone", () => {
  it("each row that this chunk adds answers a paired phone not found, as the home listener does for every local row", async () => {
    const server = await lab.serve(atHome());
    const owner = await Browser.signIn(server);
    const phone = await phoneOf(server, owner);
    const rows: readonly (readonly [string, string, boolean])[] = [
      ["GET", "/evolve/candidates/lesson-x", false],
      ["GET", "/evolve/candidates/lesson-x/change", false],
      ["GET", "/evolve/candidates/lesson-x/bundle", false],
      ["GET", "/evolve/edits/skill.x", false],
      ["POST", "/evolve/rollback/skill.x", true],
      ["POST", "/evolve/go-on", true],
      ["GET", "/ability", false],
      ["GET", "/ability/levels", false],
      ["GET", "/brake", false],
      ["POST", "/brake/release", true],
      ["GET", "/restore/preview", false],
      ["POST", "/restore", true],
      ["GET", "/organs", false],
      ["GET", "/costs", false],
      ["GET", "/record-numbers", false],
      ["POST", "/organs/organ-x/archive", true],
      ["POST", "/organs/organ-x/restore", true],
      ["POST", "/organs/organ-x/enable", true],
      ["POST", "/organs/organ-x/disable", true],
    ];
    for (const [method, path, command] of rows) {
      const refused = await phone.ask(
        method,
        path,
        command ? { command_id: command_id() } : undefined,
      );
      expect([path, refused.status, codeOf(refused)]).toEqual([path, 404, "ERR_NOT_FOUND"]);
    }
  });
});

it("a phone hears that the kernel cannot start, and not why, because the reason can name a folder of the owner", async () => {
  const own = await Lab.open();
  try {
    let isGone = false;
    // stands in: a kernel that cannot start again (`ensureKernel` in the client). The kernel before it is real, and it is really killed.
    const openDevice: NonNullable<typeof own.ports.openDevice> = (token) => {
      const message =
        "the kernel did not start: the folder /srv/nobodys-folder is writable by others";
      if (isGone) throw new KernelError({ code: "ERR_KERNEL_START", message, outcome: "not_sent" });
      return own.ports.openDevice?.(token) ?? Promise.reject(new Error("no device"));
    };
    const server = await own.serve({ ...atHome(), ports: { ...own.ports, openDevice } });
    const phone = await phoneOf(server, await Browser.signIn(server));
    expect((await phone.ask("GET", "/approvals")).status).toBe(200);
    isGone = true;
    await own.crash();
    const answer = await phone.ask("GET", "/approvals");
    expect([answer.status, codeOf(answer)]).toEqual([500, "ERR_KERNEL_START"]);
    expect(answer.text).not.toContain("nobodys-folder");
    expect(answer.text).toContain("The computer says more");
  } finally {
    await own.close();
  }
});
