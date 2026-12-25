/** A script that leads agents, in the real virtual machine, with real agents and real checks (plan §8.3). */
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { canonicalJson, type JsonValue } from "@harness/protocol";
import type { TaskContract } from "@harness/runtime";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { bash } from "../../cli/test/support/workshop.ts";
import { args, call, calls, closeReplays } from "../../runtime/test/support/replay.ts";
import { answers, held, type Plays, stuck, type Turn, wrote } from "./support/site.ts";
import { Team } from "./support/team.ts";

let team: Team;
const begin = async (contract: Partial<TaskContract> = {}) => {
  team = await Team.open(contract);
};
const end = async () => {
  await closeReplays();
  await team.close();
};
beforeEach(() => begin());
afterEach(end);

interface Asked {
  readonly task: string;
  readonly scope: readonly string[];
  readonly done?: readonly string[];
}
/** The name that the part of an agent gets. It follows from what the script asks for, so it is the same when the script runs again. */
const partOf = (asked: Asked): string => {
  const said = canonicalJson(["agent", asked] as unknown as JsonValue);
  return `s-${createHash("sha256").update(said).digest("hex").slice(0, 16)}-1`;
};
/** What the agents say, each one by what it was asked. */
const plays = (...all: readonly (readonly [Asked, ...(readonly Turn[])[]])[]): Plays =>
  Object.fromEntries(all.map(([asked, ...tries]) => [partOf(asked), tries]));
const go = (script: string, said: Plays) => team.run({ way: "scripted", script }, said);
/** An agent that writes the file of its task. */
const writer = ({ task }: Asked): readonly Turn[] =>
  wrote({ [`${task}/x`]: task }, `έγινε το ${task}`);
const agent = (asked: Asked): string => `tools.agent(${JSON.stringify(asked)})`;
const tasks = async () =>
  (await team.site.goals()).map((goal) => /Your part is [^\n]*\n(.*)/.exec(goal)?.[1] ?? "");

describe("a script", () => {
  it("lets agents work at the same time, looks at what they give, and says the result", async () => {
    const all = ["a", "β", "c"].map((name) => ({
      ...{ task: name, scope: [name], done: [`test -f ${name}/x`] },
    }));
    // The second and the third agent have to be there before the second one gets its last answer.
    const both = Promise.withResolvers<void>();
    let waiting = 0;
    team.site.hold = async () => {
      waiting += 1;
      if (waiting === 2) both.resolve();
      await both.promise;
    };
    const waits = (asked: Asked) => [
      ...writer(asked).slice(0, 1),
      held(answers(`έγινε το ${asked.task}`)),
    ];
    const [a, b, c] = all;
    if (a === undefined || b === undefined || c === undefined) throw new Error("three tasks");
    const { receipt, answer } = await go(
      `
      const all = await Promise.all([${all.map(agent).join(", ")}]);
      await tools.say("έτοιμα: " + all.filter((one) => one.ok).length);
      const good = await tools.check("test -f a/x");
      const bad = await tools.check({ command: "test -f λείπει" });
      return { texts: all.map((one) => one.text), files: all.flatMap((one) => one.files), good: good.ok, bad };`,
      plays([a, writer(a)], [b, waits(b)], [c, waits(c)]),
    );
    expect(receipt.terminal_state).toBe("succeeded");
    expect(JSON.parse(answer)).toEqual({
      texts: ["έγινε το a", "έγινε το β", "έγινε το c"],
      files: ["a/x", "β/x", "c/x"],
      good: true,
      bad: { ok: false, text: expect.stringMatching(/^exit 1/) },
    });
    expect(team.notes).toContain("έτοιμα: 3");
    for (const { task } of all) expect(team.site.accepted(`${task}/x`)).toBe(task);
  });

  it("hears of every file of a part, also of more than one line of the record can name", async () => {
    const many = { task: "πολλά", scope: ["a"] };
    // Together these names are longer than what one line of the record can hold of them.
    const names = Array.from({ length: 100 }, (_, at) => `a/${100 + at}-${"x".repeat(200)}`);
    const write = (path: string) => [call(path.slice(2, 5), "write"), args({ path, text: "α" })];
    const { answer } = await go(
      `const { files } = await ${agent(many)};
       return files.map((name) => name.slice(0, 5));`,
      plays([
        many,
        // One answer has at most 64 calls.
        [
          calls(...names.slice(0, 50).flatMap(write)),
          calls(...names.slice(50).flatMap(write)),
          answers(),
        ],
      ]),
    );
    expect(JSON.parse(answer)).toEqual(names.map((name) => name.slice(0, 5)));
  });

  it("hears that a part has failed and can do something else", async () => {
    const [first, second] = [
      { task: "δύσκολο", scope: ["d"] },
      { task: "d", scope: ["d"] },
    ];
    const { receipt, answer } = await go(
      `const first = await ${agent(first)};
       if (first.ok) return "?";
       const second = await ${agent(second)};
       return first.text + " / " + second.text;`,
      plays([first, stuck(), stuck()], [second, writer(second)]),
    );
    expect(receipt.terminal_state).toBe("succeeded");
    expect(answer).toBe("repeated_failure / έγινε το d");
  });

  it("goes on after a crash from the last finished step, and asks nobody twice", async () => {
    const [a, b] = [
      { task: "a", scope: ["a"] },
      { task: "β", scope: ["β"] },
    ];
    const script = `
      const one = await ${agent(a)};
      const seen = await tools.check("test -f a/x");
      const same = await tools.check("test -f a/x");
      const two = await ${agent(b)};
      return [one.text, seen.ok, same.ok, two.text].join(", ");`;
    team.site.hold = () => new Promise(() => undefined);
    const steps = async () => (await team.site.recorded()).steps.size;
    await team.killed(
      { way: "scripted", script },
      plays([a, writer(a)], [b, [held(answers())]]),
      // The second agent waits for its model.
      async () => (await team.states()).some((one) => one.endsWith(": working")) && waits(3),
    );
    expect(await steps()).toBe(2);
    const { answer } = await team.run(null, plays([b, writer(b)]));
    expect(answer).toBe("έγινε το a, true, true, έγινε το β");
    // The second agent is the one that was lost, and the checks that have their result are not run again.
    expect(await tasks()).toEqual(["a", "β"]);
    expect(await steps()).toBe(2);
  });

  it("waits for agents that it has forgotten, and their work counts", async () => {
    const a = { task: "a", scope: ["a"] };
    const { answer } = await go(
      `${agent(a)}.catch(() => 0); await tools.check("test -f α.txt");`,
      plays([a, writer(a)]),
    );
    expect(team.site.accepted("a/x")).toBe("a");
    expect(answer).toContain("(accepted): a");
  });

  it("puts agents with a common place one after the other", async () => {
    const all = [1, 2, 3].map((n) => ({ task: `γράψε ${n}`, scope: ["Κοινό"] }));
    const writes = ({ task }: Asked) => wrote({ [`Κοινό/${task}`]: "x" });
    await go(
      `await Promise.all([${all.map(agent).join(", ")}]);`,
      plays(...all.map((one) => [one, writes(one)] as const)),
    );
    expect(await team.site.most()).toBe(1);
    for (const { task } of all) expect(team.site.accepted(`Κοινό/${task}`)).toBe("x");
  });

  it("puts them one after the other also when the record is slow", async () => {
    const all = ["Κοινό", "κοινό/x", "a"].map((place) => ({ task: place, scope: [place] }));
    await go(
      `await Promise.all([${all.map(agent).join(", ")}]);`,
      plays(...all.map((one) => [one, [answers()]] as const)),
    );
    // Nobody waits between the three calls, and each write to the kernel takes its time. Still each one sees who was there before it.
    const cards = (await team.site.recorded()).cards.map(({ card }) => card);
    expect(cards.map(({ behind }) => behind)).toEqual([[], [cards[0]?.id], []]);
  });

  it("that breaks ends the task with its reason, and what was accepted stays", async () => {
    const a = { task: "a", scope: ["a"] };
    const { receipt } = await go(
      `await ${agent(a)}; throw new Error("λάθος στο σενάριο");`,
      plays([a, writer(a)]),
    );
    expect(receipt).toMatchObject({ terminal_state: "failed", state_reason: "script_failed" });
    expect(team.notes.join()).toContain("λάθος στο σενάριο");
    expect(team.site.accepted("a/x")).toBe("a");
  });

  it("reaches nothing but its three calls, and no place that the task does not have", async () => {
    await end();
    await begin({ editable_scope: ["a"] });
    const { answer } = await go(
      `const said = [];
       for (const values of [{ task: "x", scope: ["../b"] }, { task: "x", scope: ["b"] }, { task: " " }, {}, null])
         said.push(await tools.agent(values).then(() => "?", (error) => String(error.message)));
       said.push([typeof process, typeof require, typeof fetch, typeof setTimeout].join());
       return said;`,
      {},
    );
    const [outside, foreign, ...rest] = JSON.parse(answer);
    expect(outside).toContain("is no place in the project");
    expect(foreign).toContain("wants b, which this task may not change");
    expect(rest.slice(0, 3).every((text: string) => text.includes("agent needs a task"))).toBe(
      true,
    );
    expect(rest[3]).toBe("undefined,undefined,undefined,undefined");
    expect(await team.runs()).toEqual([]);
  });

  it("without an end is stopped with the task", async () => {
    const work = go(`for (;;) await tools.check("test -f " + Math.random());`, {});
    while ((await team.site.recorded()).steps.size < 2)
      await new Promise((next) => setTimeout(next, 50));
    team.site.stop.abort();
    expect((await work).receipt.terminal_state).toBe("cancelled");
  });

  it("ends when something has an end that nobody knows", async () => {
    const a = { task: "a", scope: ["a"] };
    const script = `await ${agent(a)}; return "όλα καλά";`;
    const started = `${team.site.placeFor(partOf(a), 1).folder}/a/y`;
    // The program dies while a command of the agent runs.
    await team.killed(
      { way: "scripted", script },
      plays([a, [...writer(a).slice(0, 1), bash("sleep 60 > a/y")]]),
      async () => existsSync(started),
    );
    const { receipt } = await team.run(null, {});
    expect(receipt).toMatchObject({ terminal_state: "failed", state_reason: "effect_unknown" });
  });
});

/** So many requests have reached the model. */
const waits = (requests: number): boolean => team.site.requests.length >= requests;
