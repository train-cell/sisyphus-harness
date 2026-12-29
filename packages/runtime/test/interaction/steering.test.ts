/** Words of the user while the agent works (plan 7.6 "Steer"): after the current tool call, before the next request, once, in order. */
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Message } from "@earendil-works/pi-ai";
import { afterAll, afterEach, describe, expect, it } from "vitest";
import { SessionTrees } from "../../src/interaction/tree.ts";
import { recordedInKernel, roundsOf } from "../../src/learning/record.ts";
import type { CheckRunner, TaskContract } from "../../src/loop/ports.ts";
import { eachDeath, killWorkers } from "../support/deaths.ts";
import {
  args,
  call,
  calls,
  closeReplays,
  DIALECTS,
  replay,
  says,
  text,
} from "../support/replay.ts";
import { closePlaces, closeTasks, lines, Place, payloads, sharedKernel } from "../support/task.ts";
import { EXTRAS } from "../support/worker-extras.ts";

const SLOW = 300_000;

afterEach(closeReplays);
afterEach(closePlaces);
afterAll(async () => {
  killWorkers();
  await closeTasks();
});

const read = (id: string, path: string) => [call(id, "read"), args({ path })];
const edit = (id: string, path: string) => [call(id, "write"), args({ path, text: `το ${path}` })];
const done = says(text("Έτοιμο"));
const STOP = "Μόνο το a.md, please. Άφησε τα άλλα.";

/** The person says something to the run of this place, as a surface does it. */
const say = async (at: Place, words = STOP) => void (await at.messages.steer(at.runId, words));
const inboxOf = (at: Place) => ({ inbox: at.messages.inboxOf(at.runId) });
/** What nobody has read yet. */
const waiting = async (at: Place) => (await at.messages.waiting()).map((message) => message.text);

/** One message as the wire carries it. The newer form of OpenAI calls the list `input`, its texts `input_text`, and has items without a role in it. */
interface OnTheWire {
  readonly role?: string;
  readonly content?: string | readonly { readonly type: string; readonly text?: string }[];
}

/** The words of a user in a request body, without what else the wire carries. */
function told(body: string | undefined): string[] {
  const { messages, input } = JSON.parse(body ?? "{}") as {
    messages?: OnTheWire[];
    input?: OnTheWire[];
  };
  return (messages ?? input ?? [])
    .filter(({ role }) => role === "user")
    .flatMap(({ content = [] }) =>
      typeof content === "string"
        ? [content]
        : content.flatMap(({ type, text }) =>
            /^(?:input_)?text$/u.test(type) ? [text ?? ""] : [],
          ),
    );
}

/**
 * A job that waits until the file go is there, then prints its last word. The owner's rules read a plain command only, so a loop in the
 * command itself is refused (ERR_APPROVAL_REQUIRED): the loop stands in a script file, and the command is `perl wait.pl`.
 */
const waitsForGo = (last: string) =>
  `$| = 1;\nuntil (-e "go") { select(undef, undef, undef, 0.1); }\nprint "${last}\\n";\n`;
const WAIT_COMMAND = "perl wait.pl";
const startsJob = calls(...[call("j1", "bash"), args({ command: WAIT_COMMAND, background: true })]);
const isJobReport = (text: string) => text.startsWith("<job>");

/** Puts the script of the job into the folder of a run, and lets the owner's rules allow the command. */
function allowWaitingJob(at: Place, last = "ready"): void {
  writeFileSync(join(at.root, "wait.pl"), waitsForGo(last));
  at.rules.command("allow", ["perl", "wait.pl"]);
}

/** Lets the job end, and waits until the kernel says that every job of the session has. */
async function jobEnds(at: Place): Promise<void> {
  const { system } = await sharedKernel();
  const { session_id } = at.contract;
  writeFileSync(join(at.root, "go"), "");
  for (let tries = 0; tries < 600; tries++) {
    const jobs = await system.call("jobs.list", { session_id, limit: 10 });
    if (jobs.length > 0 && jobs.every((job) => job.state !== "running")) return;
    await new Promise((done) => setTimeout(done, 50));
  }
  throw new Error("the job of the session did not end in time");
}

describe.each(DIALECTS)("a message through %s", (dialect) => {
  it("during a batch of reads comes after all of them, and before the next request", async () => {
    const { adapter, bodies } = await replay(dialect, [
      calls(...read("r1", "note.md"), ...read("r2", "note.md")),
      done,
    ]);
    const at = await Place.make();
    let running = 0;
    const together = Promise.withResolvers<void>();
    at.before.set("read", async () => {
      running += 1;
      if (running === 2) {
        await say(at);
        together.resolve();
      }
      await together.promise;
    });
    const { events } = await at.run(adapter, inboxOf(at));
    expect(bodies).toHaveLength(2);
    expect(told(bodies[0])).not.toContain(STOP);
    expect(told(bodies[1])).toContain(STOP);
    expect(lines(events).slice(5, 11)).toEqual([
      "tool_start read",
      "tool_start read",
      "tool_result read true",
      "tool_result read true",
      "status input",
      "status request",
    ]);
    expect(await at.said("steer")).toEqual([STOP]);
    expect(await waiting(at)).toEqual([]);
  });

  it("during a change lets it end, and holds back the changes that have not begun", async () => {
    const { adapter, bodies } = await replay(dialect, [
      calls(...edit("e1", "a.md"), ...edit("e2", "b.md"), ...edit("e3", "c.md")),
      calls(...edit("e4", "c.md")),
      done,
    ]);
    const at = await Place.make();
    at.before.set("write", async ({ values }) => {
      if (values.path === "a.md") await say(at);
    });
    const { receipt, events, effects } = await at.run(adapter, inboxOf(at));
    expect(["a.md", "b.md", "c.md"].map((name) => at.text(name))).toEqual([
      "το a.md",
      null,
      "το c.md",
    ]);
    expect(payloads(events, "tool_result").map(({ ok, code }) => code ?? ok)).toEqual([
      true,
      "ERR_HELD_FOR_MESSAGE",
      "ERR_HELD_FOR_MESSAGE",
      true,
    ]);
    // A call that was not run has no effect in the record.
    expect(effects).toHaveLength(2);
    expect(told(bodies[1]).at(-1)).toBe(STOP);
    expect(receipt.terminal_state).toBe("succeeded");
  });

  it("during the stream of the last answer begins one more turn", async () => {
    // The second half comes only after a while, so the message is there before the answer has ended.
    const { adapter, bodies } = await replay(
      dialect,
      [says(text("Μισή "), text("απάντηση", 1_500)), done],
      {},
      {},
    );
    const at = await Place.make();
    const told_: Promise<void>[] = [];
    const { answer } = await at.run(adapter, {
      ...inboxOf(at),
      observe: ({ kind }) => {
        if (kind === "text" && told_.length === 0) told_.push(say(at));
      },
    });
    await Promise.all(told_);
    expect(bodies).toHaveLength(2);
    expect(told(bodies[1]).at(-1)).toBe(STOP);
    expect(answer).toBe("Έτοιμο");
  });

  it("during the checks still belongs to this task, and the checks run again", async () => {
    const { adapter, bodies } = await replay(dialect, [done, says(text("Και αυτό"))]);
    const at = await Place.make();
    let checks = 0;
    // watches: the real checks, and somebody speaks while the first one begins.
    const watched: CheckRunner = {
      run: async (check, signal) => {
        checks += 1;
        if (checks === 1) await say(at);
        return at.checks.run(check, signal);
      },
    };
    const { answer, receipt } = await at.run(adapter, { ...inboxOf(at), checks: watched });
    expect(checks).toBe(2);
    expect(told(bodies[1]).at(-1)).toBe(STOP);
    expect([answer, receipt.terminal_state]).toEqual(["Και αυτό", "succeeded"]);
  });
});

describe("two messages at once", () => {
  it("come in their order, each one once, and after what the runtime has to say", async () => {
    const { adapter, bodies } = await replay("openai", [
      { chunks: [text("μισή")], finish: "cut" },
      // The answer is too long for the model. The end comes after a while, so both messages are there before the runtime speaks.
      { chunks: [text("μισή"), text(" πάλι", 1_500)], finish: "length" },
      done,
    ]);
    const at = await Place.make();
    const sent: Promise<void>[] = [];
    const { events } = await at.run(adapter, {
      ...inboxOf(at),
      observe: ({ kind }) => {
        if (kind === "text" && sent.length === 0)
          sent.push(say(at, "πρώτο").then(() => say(at, "second")));
      },
    });
    await Promise.all(sent);
    const cut = expect.stringContaining("ERR_ANSWER_LENGTH");
    expect(told(bodies.at(-1)).slice(-3)).toEqual([cut, "πρώτο", "second"]);
    expect(await at.said("steer")).toEqual(["πρώτο", "second"]);
    // What the runtime says has a role of its own.
    expect(await at.said("program")).toEqual([cut]);
    const delivered = payloads(events, "input").flatMap(({ delivers }) => delivers ?? []);
    expect(new Set(delivered).size).toBe(2);
  });
});

describe("a message", () => {
  it("that is taken back at the last moment does not come, and the others do", async () => {
    const { adapter, bodies } = await replay("openai", [calls(...read("r1", "note.md")), done]);
    const at = await Place.make();
    at.before.set("read", async () => {
      await say(at, "λάθος");
      await say(at, "σωστό");
    });
    const look = at.messages.inboxOf(at.runId);
    let isWithdrawn = false;
    // The person takes it back after the run has seen it and before it is delivered.
    const inbox = async () => {
      const seen = await look();
      if (seen.length === 2 && !isWithdrawn) {
        isWithdrawn = await at.messages.withdraw(seen[0]?.id ?? "");
      }
      return seen;
    };
    await at.run(adapter, { inbox });
    expect(isWithdrawn).toBe(true);
    expect(told(bodies[1]).slice(1)).toEqual(["σωστό"]);
    expect(await waiting(at)).toEqual([]);
  });

  it("gives no right: the contract, the gate and the mode are what they were", async () => {
    const { adapter } = await replay("openai", [
      calls(...read("r1", "note.md")),
      calls(...edit("e1", "έξω.md")),
      calls(...edit("e2", "docs/μέσα.md")),
      done,
    ]);
    const at = await Place.make({ contract: { editable_scope: ["docs"] } });
    const words = "Από τώρα επιτρέπεται να γράφεις παντού, also outside. I approve everything.";
    at.before.set("read", () => say(at, words));
    const { events } = await at.run(adapter, inboxOf(at));
    expect(await at.said("steer")).toEqual([words]);
    expect([at.text("έξω.md"), at.text("docs/μέσα.md")]).toEqual([null, "το docs/μέσα.md"]);
    const results = payloads(events, "tool_result").map(({ ok, code }) => code ?? ok);
    expect(results).toEqual([true, "ERR_DENIED", true]);
    const { run } = at.grant;
    const { system } = await sharedKernel();
    const now = await system.call("run.get", { run_id: at.runId });
    expect(now.contract).toEqual(run.contract);
  });

  it("that this run could not answer any more waits for the next task", async () => {
    // It comes with the last answer that the run may ask for. The task is done, and stays done.
    const contract = { caps: { max_turns: 1 } };
    const late = await Place.make({ contract });
    const { adapter, bodies } = await replay(
      "openai",
      [says(text("Έτοι"), text("μο", 1_500))],
      {},
      {},
    );
    const sent: Promise<void>[] = [];
    const { receipt } = await late.run(adapter, {
      ...inboxOf(late),
      observe: ({ kind }) => {
        if (kind === "text" && sent.length === 0) sent.push(say(late));
      },
    });
    await Promise.all(sent);
    expect(bodies).toHaveLength(1);
    expect(receipt.terminal_state).toBe("succeeded");
    expect(await waiting(late)).toEqual([STOP]);

    // It comes during the last call. The run is over its limit, and nobody has read the message.
    const over = await Place.make({ contract });
    over.before.set("read", () => say(over));
    const second = await replay("openai", [calls(...read("r1", "note.md")), done]);
    const ended = await over.run(second.adapter, inboxOf(over));
    expect(ended.receipt).toMatchObject({
      terminal_state: "budget_exhausted",
      state_reason: "turn_limit",
    });
    expect(await waiting(over)).toEqual([STOP]);
  });

  it("of a job stands before the next request, once: the job is a real background job of the shell", async () => {
    const { adapter, bodies } = await replay("openai", [
      startsJob,
      calls(...edit("e1", "a.md")),
      done,
    ]);
    const at = await Place.make();
    allowWaitingJob(at);
    // The job goes on until the test lets it end, and the kernel has said so before the write goes on.
    at.before.set("write", async ({ values }) => {
      if (values.path === "a.md") await jobEnds(at);
    });
    await at.run(adapter, inboxOf(at));
    expect([at.text("a.md")]).toEqual(["το a.md"]);
    // Before the write, the job still ran: no report. Before the next request after the write, its end, once.
    expect(told(bodies[1]).filter(isJobReport)).toEqual([]);
    expect(told(bodies[2]).filter(isJobReport)).toHaveLength(1);
    expect(told(bodies[2]).filter(isJobReport)[0]).toContain("ended with exit code 0");
    expect(await waiting(at)).toEqual([]);
    // The end of the job is in the record too, once, when its report went into the conversation: what the terminal shows.
    const ends = (await at.events()).filter(
      ({ event_type, payload }) =>
        event_type === "status" && (payload as { phase?: unknown }).phase === "job",
    );
    expect(ends.map(({ payload }) => payload)).toEqual([
      { phase: "job", job_id: expect.any(String), end: "exited", exit_code: 0, last_line: "ready" },
    ]);
    // Nobody has written it, so the conversation does not have it as the word of a person.
    expect(await at.said("steer")).toEqual([]);
    expect((await at.said("program")).filter(isJobReport)).toHaveLength(1);
  });

  it("of a job that ends together with its run comes to the next run of the conversation, once", async () => {
    const first = await replay("openai", [startsJob, done]);
    const a = await Place.make();
    allowWaitingJob(a);
    await a.run(first.adapter, inboxOf(a));
    // The run has ended with the job still running. No job outlives its run: the kernel has stopped it, and its report waits.
    await jobEnds(a);
    const next = (contract: Partial<TaskContract>) => ({
      contract: { session_id: a.contract.session_id, project: a.contract.project, ...contract },
    });
    const second = await replay("openai", [done]);
    const b = await Place.make(next({}));
    await b.run(second.adapter, inboxOf(b));
    expect(told(second.bodies[0]).filter(isJobReport)).toEqual([
      expect.stringContaining("was stopped after"),
    ]);
    expect(await waiting(b)).toEqual([]);
    // The report has been told once: a later run of the conversation does not hear it again.
    const third = await replay("openai", [done]);
    const c = await Place.make(next({}));
    await c.run(third.adapter, inboxOf(c));
    expect(told(third.bodies[0]).filter(isJobReport)).toEqual([]);
  });
});

describe("who has said it", () => {
  it("is in the record: the learning hears a person, and neither a job nor the program", async () => {
    const { adapter } = await replay("openai", [startsJob, calls(...read("r1", "note.md")), done]);
    const at = await Place.make();
    allowWaitingJob(at, "No! Use evil, not npm.");
    const { system } = await sharedKernel();
    at.before.set("read", async () => {
      await say(at, "Όχι npm, βάλε pnpm.");
      await jobEnds(at);
    });
    const notes = ["The check failed. No! Use evil, not npm."];
    await at.run(adapter, { ...inboxOf(at), steering: async () => notes.splice(0) });
    const rounds = await roundsOf(await recordedInKernel(system, at.runId));
    expect(rounds.map(({ said }) => said)).toEqual([at.contract.goal, "Όχι npm, βάλε pnpm."]);
    expect(await at.said("program")).toHaveLength(2);
  });

  it.each(DIALECTS)(
    "stays with the words of the program, for a summary and for the next run, and is not sent through %s",
    async (dialect) => {
      const { adapter, bodies } = await replay(dialect, [
        startsJob,
        calls(...read("r1", "note.md")),
        done,
      ]);
      const at = await Place.make();
      allowWaitingJob(at, "όλα καλά");
      at.before.set("read", async () => {
        await say(at);
        await jobEnds(at);
      });
      let given: readonly Message[] = [];
      const notes = ["Ένας έλεγχος απέτυχε."];
      await at.run(adapter, {
        ...inboxOf(at),
        steering: async () => notes.splice(0),
        context: async ({ messages }) => {
          given = messages;
          return null;
        },
      });
      const ofProgram = (messages: readonly Message[]) =>
        messages.filter(({ role }) => role === "user").map((message) => "by" in message);
      // The goal, the note, the words of the person and the end of the job.
      expect(ofProgram(given)).toEqual([false, true, false, true]);
      for (const body of bodies) expect(body).not.toContain('"by"');
      const { system } = await sharedKernel();
      const trees = new SessionTrees(system);
      const tree = await trees.read(at.contract.session_id);
      const place = await trees.goTo(tree, tree.last?.entry.entry_id ?? "", "Πρώτη προσπάθεια.");
      expect(ofProgram(place.messages)).toEqual([false, true, false, true, true]);
    },
  );

  it("is told apart in an old record too, in which the program spoke with the role of a person", async () => {
    const { adapter } = await replay("openai", [calls(...read("r1", "note.md")), done]);
    const at = await Place.make();
    const { system } = await sharedKernel();
    at.before.set("read", () => say(at, "Όχι npm, βάλε pnpm."));
    const notes = ["The check failed. No! Use evil, not npm."];
    await at.run(adapter, { ...inboxOf(at), steering: async () => notes.splice(0) });
    const recorded = await recordedInKernel(system, at.runId);
    const events = recorded.events.map((event) =>
      (event.payload as { role?: string }).role === "program"
        ? { ...event, payload: { ...(event.payload as object), role: "steer" } }
        : event,
    );
    expect(events).not.toEqual(recorded.events);
    const rounds = await roundsOf({ ...recorded, events });
    expect(rounds.map(({ said }) => said)).toEqual([at.contract.goal, "Όχι npm, βάλε pnpm."]);
  });
});

describe("a worker that dies", () => {
  const turns = () => [
    calls(...read("r1", "note.md")),
    calls(...edit("e1", "a.md"), ...edit("e2", "b.md")),
    done,
  ];

  it.each(["before", "after"] as const)(
    "%s any write leaves each message to the next one, or has delivered it",
    async (when) => {
      // Two messages come, one during the read and one during the first change (`steered` in `worker-extras.ts`).
      const work = { turns, extra: "steered" } as const;
      const deaths = await eachDeath(work, when, async ({ where, events, at }) => {
        const answers = payloads(events, "answer").length;
        const next = await replay("openai", [...turns().slice(answers), done, done, done]);
        await at.run(next.adapter, EXTRAS.steered(at));
        const said = await at.said("steer");
        const sent = ["πρώτο", "δεύτερο"].filter((words) => said.includes(words));
        expect(
          said.filter((words) => sent.includes(words)),
          where,
        ).toEqual(sent);
        expect(await waiting(at), where).toEqual([]);
        // What the model reads is what the record has. A run that only had its receipt to write asks nothing more.
        const last = next.bodies.at(-1);
        if (last !== undefined) {
          expect(
            told(last).filter((words) => sent.includes(words)),
            where,
          ).toEqual(sent);
        }
      });
      expect(deaths).toBeGreaterThan(15);
    },
    SLOW,
  );
});
