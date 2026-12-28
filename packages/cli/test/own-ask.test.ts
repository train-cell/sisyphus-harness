/**
 * `ask`: a run asks the person in the middle of its work (plan §7.6). The command line, the kernel, the record and the line of messages are the
 * real ones, and somebody types at the terminal or writes from another place. stands in: the replay server, for a real model, which would cost
 * money.
 */
import { setInterval } from "node:timers/promises";
import { stripVTControlCharacters } from "node:util";
import { type NewEvent, SessionMessages } from "@harness/runtime";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { args, call, calls, closeReplays, says, text } from "../../runtime/test/support/replay.ts";
import { beginRun } from "../src/gateway/begin.ts";
import { eventsOf, hasEnded } from "../src/runs.ts";
import { openAsk } from "../src/show/asked.ts";
import type { Conversations } from "../src/show/standing.ts";
import { askerOf } from "../src/work/asker.ts";
import { startRun } from "./support/cut-off.ts";
import { flat } from "./support/team.ts";
import type { Around, Reply } from "./support/terminal.ts";
import { Workshop } from "./support/workshop.ts";

let shop: Workshop;
beforeAll(async () => {
  shop = await Workshop.open();
  await shop.scene([says(text("Έτοιμο."))]);
  await switched("on");
});
afterAll(async () => {
  await closeReplays();
  await shop.close();
});

async function switched(value: "on" | "off"): Promise<void> {
  expect((await shop.cli(["flags", "set", "tools.ask", value])).exit).toBe(0);
}
const WHICH = { question: "Ποια βάση θέλεις;", choices: ["SQLite", "PostgreSQL"] };
const ask = (values: object = WHICH, id = "a1") => calls(call(id, "ask"), args(values));
const DONE = says(text("Εντάξει."));
const PROMPT = "Your answer, or Enter for none:";
const seated = (...replies: Reply[]): Around => ({ isTerminal: true, columns: 100, replies });
const run = (around: Around, ...more: string[]) =>
  shop.cli(["run", "Διάλεξε βάση", "-m", "accept-edits", ...more], around);
type Server = Awaited<ReturnType<Workshop["scene"]>>;
const requestsOf = (server: Server) => server.player.requests.map(({ request }) => request);
/** What the model has read in its second request, after its question. */
const heard = (server: Server) =>
  (requestsOf(server)[1]?.messages ?? []).slice(-2).map(({ role, text: said }) => [role, said]);

const newest = async () => {
  const { runs } = await shop.at.system.call("run.list", { limit: 1 });
  const [first] = runs;
  if (first === undefined) throw new Error("no run is there");
  return first;
};

/** The run that works now, once its question stands in the record. The one before it had a question too, and has ended. */
async function asking() {
  for await (const _ of setInterval(200, null, { signal: AbortSignal.timeout(30_000) })) {
    const run = await newest();
    if (hasEnded(run)) continue;
    for await (const { payload } of eventsOf(shop.at.system, run.run_id))
      if ((payload as { phase?: unknown }).phase === "asks") return { run, payload };
  }
  throw new Error("no run has asked");
}

/** What the record of a run says about its questions, in order. */
async function phasesOf({ run_id }: { readonly run_id: string }): Promise<string[]> {
  const found: string[] = [];
  for await (const { payload } of eventsOf(shop.at.system, run_id)) {
    const { phase } = payload as { phase?: unknown };
    if (phase === "asks" || phase === "asks_over") found.push(phase);
  }
  return found;
}

describe("a question of the model", () => {
  it("is shown with its choices, and a number that the person types is that choice, as their own message", async () => {
    const server = await shop.scene([ask(), DONE]);
    const ran = await run(seated([PROMPT, "2"]));
    expect(ran.exit, flat(ran)).toBe(0);
    const screen = stripVTControlCharacters(ran.screen);
    expect(screen).toContain(
      "? the model asks you\nΠοια βάση θέλεις;\n  1. SQLite\n  2. PostgreSQL",
    );
    // One question, once on the screen.
    expect(screen.split("Ποια βάση θέλεις;")).toHaveLength(3);
    const [result, message] = heard(server);
    expect(result?.[1]).toContain("Their message follows");
    expect(message).toEqual(["user", expect.stringContaining("PostgreSQL")]);
  });

  it("takes own words, and none at all is no failure", async () => {
    const own = await shop.scene([ask(), DONE]);
    await run(seated([PROMPT, "Όποια δεν θέλει server"]));
    expect(heard(own)[1]?.[1]).toContain("Όποια δεν θέλει server");
    const none = await shop.scene([ask(), DONE]);
    const ran = await run(seated([PROMPT, ""]));
    expect(ran.exit, flat(ran)).toBe(0);
    expect(heard(none).at(-1)?.[1]).toContain("Nobody has answered");
  });

  it("is answered from another place while nobody sits here, and stands in the record with its choices", async () => {
    const server = await shop.scene([ask(), DONE]);
    const running = run({}, "--wait-minutes", "2");
    const { run: asks, payload } = await asking();
    expect(payload).toEqual({ phase: "asks", ...WHICH });
    const { run_id, session_id } = asks;
    await new SessionMessages(shop.at.system, session_id).steer(run_id, "Η πρώτη");
    const ran = await running;
    expect(ran.exit, flat(ran)).toBe(0);
    expect(heard(server)[1]?.[1]).toContain("Η πρώτη");
  });

  it("makes its conversation one that waits for the person, and tell answers it with the number of a choice", async () => {
    const server = await shop.scene([ask(), DONE]);
    const running = run({}, "--wait-minutes", "2");
    const { run: asks } = await asking();
    const { session_id } = asks;
    const listed = async () =>
      ((await shop.cli(["sessions", "--json"])).json() as Conversations).sessions;
    const [first] = await listed();
    expect(first).toMatchObject({ session_id, now: { state: "waits", asks: WHICH } });
    const { out } = await shop.cli(["sessions"]);
    expect(out).toMatch(/\? waits for you .*Διάλεξε βάση/u);
    expect(out).toContain("Ποια βάση θέλεις; (1) SQLite (2) PostgreSQL");
    const [, typed = ""] = /tell (\S+) "…"/u.exec(out) ?? [];
    expect((await shop.cli(["tell", typed, "2"])).exit).toBe(0);
    const ran = await running;
    expect(ran.exit, flat(ran)).toBe(0);
    expect(heard(server)[1]?.[1]).toContain("PostgreSQL");
    const over = (await listed()).find((one) => one.session_id === session_id);
    expect(over?.now).toMatchObject({ state: "ended", asks: null });
  });

  it("is open in the record until its answer, or until somebody goes on with the run", async () => {
    const asked = { phase: "asks", ...WHICH };
    const openIn = (...payloads: readonly object[]) => {
      // stands in: the kernel, which gives the events of a run as they were written.
      const system = {
        call: async () => ({
          head_seq: payloads.length,
          events: payloads.map((payload) => ({ payload })),
        }),
      } as unknown as Parameters<typeof openAsk>[0];
      return openAsk(system, "run-1");
    };
    expect(await openIn(asked)).toEqual(WHICH);
    expect(await openIn(asked, { phase: "asks_over" })).toBeNull();
    expect(await openIn(asked, { phase: "resumed" })).toBeNull();
    expect(await openIn(asked, { phase: "asks_over" }, asked)).toEqual(WHICH);
  });

  it("is not answered by words for another run of the conversation", async () => {
    await shop.scene([DONE]);
    await run({});
    const { run_id: runId, session_id } = await newest();
    const messages = new SessionMessages(shop.at.system, session_id);
    const sent: string[] = [];
    // The words come while the question stands there.
    const tell = async ({ payload }: NewEvent) => {
      if ((payload as { phase?: unknown }).phase === "asks")
        sent.push((await messages.steer(runId, "Για την παλιά εκτέλεση")).id);
    };
    const given = { sitting: null, patienceMs: 900, messages, tell };
    const { signal } = new AbortController();
    try {
      const other = askerOf({ ...given, runId: "run-another-one" });
      expect(await other?.ask(WHICH, signal)).toBe("nobody");
      for (const id of sent.splice(0)) await messages.withdraw(id);
      expect(await askerOf({ ...given, runId })?.ask(WHICH, signal)).toBe("answered");
    } finally {
      for (const id of sent) await messages.withdraw(id);
    }
  });

  it("goes on without an answer when the time for one is over", async () => {
    await shop.scene([DONE]);
    await run({});
    const { run_id: runId, session_id } = await newest();
    const told: unknown[] = [];
    const desk = askerOf({
      ...{ runId, sitting: null, patienceMs: 300 },
      messages: new SessionMessages(shop.at.system, session_id),
      tell: async ({ payload }) => told.push(payload),
    });
    const { signal } = new AbortController();
    expect(await desk?.ask(WHICH, signal)).toBe("nobody");
    expect(told).toEqual([
      { phase: "asks", ...WHICH },
      { phase: "asks_over", answer: "nobody" },
    ]);
  });

  it("comes one after the other when a model asks twice in one answer, and each has an answer of its own", async () => {
    const both = calls(
      ...[call("a1", "ask"), args(WHICH)],
      ...[call("a2", "ask"), args({ question: "Πού;", choices: ["Εδώ", "Αλλού"] })],
    );
    const server = await shop.scene([both, DONE]);
    const ran = await run(seated([PROMPT, "2"], ["Πού;", ""], [PROMPT, "1"]));
    expect(ran.exit, flat(ran)).toBe(0);
    const messages = requestsOf(server)[1]?.messages ?? [];
    const words = messages.filter(({ role }) => role === "user").slice(-2);
    expect(words.map(({ text: said }) => said)).toEqual([
      expect.stringContaining("PostgreSQL"),
      expect.stringContaining("Εδώ"),
    ]);
    expect(await phasesOf(await newest())).toEqual(["asks", "asks_over", "asks", "asks_over"]);
  });

  it("is not shown while words of the person wait that the model has not read, and costs none of its questions", async () => {
    await shop.scene([DONE]);
    await run({});
    const { run_id: runId, session_id } = await newest();
    const messages = new SessionMessages(shop.at.system, session_id);
    const told: unknown[] = [];
    const desk = askerOf({
      ...{ runId, sitting: null, patienceMs: 5_000, messages },
      tell: async ({ payload }) => told.push(payload),
    });
    const { signal } = new AbortController();
    const { id } = await messages.steer(runId, "Πάρε SQLite");
    try {
      expect(await desk?.ask(WHICH, signal)).toBe("earlier");
      expect(told).toEqual([]);
    } finally {
      await messages.withdraw(id);
    }
  });

  it("that nobody waits for any more is asked anew, and an answer from before is not lost when somebody goes on with the run", async () => {
    const server = await shop.scene([ask(), ask(WHICH, "a2"), DONE]);
    const { child, gone } = startRun(shop, "Διάλεξε βάση", ["-m", "accept-edits"]);
    const { run: lost } = await asking();
    child.kill("SIGKILL");
    await gone;
    const messages = new SessionMessages(shop.at.system, lost.session_id);
    await messages.steer(lost.run_id, "PostgreSQL, αν γίνεται");
    // The kernel gives a run away five seconds after its worker is gone.
    await new Promise((done) => setTimeout(done, 5_500));
    const ran = await shop.cli(["resume", lost.run_id], seated([PROMPT, "1"]));
    expect(ran.exit, flat(ran)).toBe(0);
    const second = (requestsOf(server)[1]?.messages ?? []).map(({ text: words }) => words);
    const result = second.findIndex((words) => words.includes("The worker stopped during this"));
    const answer = second.findIndex((words) => words.includes("PostgreSQL, αν γίνεται"));
    expect(result).toBeGreaterThan(0);
    expect(answer).toBeGreaterThan(result);
    expect(requestsOf(server)[2]?.messages.at(-1)?.text).toContain("SQLite");
    // The first one has no end of its own: whoever reads the record sees that the run was taken up again.
    expect(await phasesOf(lost)).toEqual(["asks", "asks", "asks_over"]);
    expect(await messages.waiting()).toEqual([]);
  });

  it("ends with the run that somebody stops", async () => {
    await shop.scene([ask(), DONE]);
    const stop = new AbortController();
    const running = run({ interrupted: stop.signal }, "--wait-minutes", "2");
    await asking();
    stop.abort();
    expect((await running).exit).toBe(130);
  });
});

describe("the tool", () => {
  const names = async (server: Server) => requestsOf(server)[0]?.tools.map(({ name }) => name);

  it("is there only when somebody can answer and the switch is on", async () => {
    const nobody = await shop.scene([DONE]);
    await run({});
    expect(await names(nobody)).not.toContain("ask");
    const here = await shop.scene([DONE]);
    await run(seated());
    expect(await names(here)).toContain("ask");
    await switched("off");
    try {
      const off = await shop.scene([DONE]);
      await run(seated());
      expect(await names(off)).not.toContain("ask");
    } finally {
      await switched("on");
    }
  });

  it("is not there for a run of the local API or of a messenger, which show no question of a model", async () => {
    const server = await shop.scene([DONE]);
    const io = { env: shop.env, interrupted: new AbortController().signal };
    const how = { io, root: shop.root, words: [], localOnly: false };
    const { run_id } = await beginRun(how, [], "Διάλεξε βάση");
    await expect
      .poll(async () => hasEnded(await shop.at.system.call("run.get", { run_id })), {
        timeout: 30_000,
      })
      .toBe(true);
    expect(await names(server)).not.toContain("ask");
  });

  it("is not there for a helper, which answers its run and not the person", async () => {
    expect((await shop.cli(["flags", "set", "tools.helper", "on"])).exit).toBe(0);
    try {
      const helper = calls(call("h1", "helper"), args({ question: "Τι γράφει το a.txt;" }));
      const server = await shop.scene([helper, says(text("Ένα.")), DONE]);
      expect((await run(seated())).exit).toBe(0);
      const offered = requestsOf(server).map(({ tools }) =>
        tools.some(({ name }) => name === "ask"),
      );
      expect(offered).toEqual([true, false, true]);
    } finally {
      await shop.cli(["flags", "set", "tools.helper", "off"]);
    }
  });

  it("gives no permission: a command that needs a yes is asked for all the same", async () => {
    const server = await shop.scene([
      ask({ question: "Να σβήσω το αρχείο;", choices: ["Ναι", "Όχι"] }),
      calls(call("b1", "bash"), args({ command: "rm -rf /tmp/nothing-is-here-at-all" })),
      DONE,
    ]);
    const ran = await run(seated([PROMPT, "1"], ["Allow this once?", "n"]));
    expect(stripVTControlCharacters(ran.screen)).toContain("Allow this once?");
    expect(requestsOf(server)[2]?.messages.at(-1)?.text).toContain("the person said no");
  });
});
