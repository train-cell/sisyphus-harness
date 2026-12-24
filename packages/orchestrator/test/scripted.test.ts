/** A script that leads agents, in the real virtual machine (plan §8.3). */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { scripted } from "../src/modes/scripted.ts";
import { done, failed, put, Site } from "./support/site.ts";
import { type Act, Team } from "./support/team.ts";

let site: Site;
let team: Team;
beforeEach(async () => {
  site = await Site.open();
  team = new Team(site);
});
afterEach(() => site.close());

/** Every agent of a script is played by one function. It finds its task in the goal. */
const go = (script: string, act: Act) => {
  const hands = team.hands({});
  const plays = new Proxy({}, { get: () => act });
  return team.run((at, board) =>
    scripted(at, board, {
      ...{ contract: team.contract, stage: site.stage, command: team.command, script, width: 4 },
      hands: { ...hands, ...team.hands(plays as Record<string, Act>) },
      note: (text) => team.notes.push(text),
    }),
  );
};
const task = (goal: string) => /Your part is [^\n]*\n(.*)/.exec(goal)?.[1] ?? "";
const files = ["a", "β", "c"];
/** Writes the file that its task names. */
const writer: Act = ({ folder, goal }) => {
  put(folder, `${task(goal)}/x`, task(goal));
  return done(`έγινε το ${task(goal)}`);
};

describe("a script", () => {
  it("lets agents work at the same time, looks at what they give, and says the result", async () => {
    const { receipt, answer } = await go(
      `
      const all = await Promise.all(${JSON.stringify(files)}.map((name) => tools.agent({ task: name, scope: [name], done: [name + "/x"] })));
      await tools.say("έτοιμα: " + all.filter((one) => one.ok).length);
      const good = await tools.check("a/x");
      const bad = await tools.check({ command: "λείπει" });
      return { texts: all.map((one) => one.text), files: all.flatMap((one) => one.files), good: good.ok, bad };`,
      writer,
    );
    expect(receipt.terminal_state).toBe("succeeded");
    expect(JSON.parse(answer)).toEqual({
      texts: ["έγινε το a", "έγινε το β", "έγινε το c"],
      files: ["a/x", "β/x", "c/x"],
      good: true,
      bad: { ok: false, text: "λείπει: λείπει" },
    });
    expect(team.notes).toContain("έτοιμα: 3");
    for (const name of files) expect(site.accepted(`${name}/x`)).toBe(name);
  });

  it("hears that a part has failed and can do something else", async () => {
    const { receipt, answer } = await go(
      `const first = await tools.agent({ task: "δύσκολο", scope: ["d"] });
       if (first.ok) return "?";
       const second = await tools.agent({ task: "d", scope: ["d"] });
       return first.text + " / " + second.text;`,
      (errand, at, signal) =>
        task(errand.goal) === "δύσκολο" ? failed("turn_limit") : writer(errand, at, signal),
    );
    expect(receipt.terminal_state).toBe("succeeded");
    expect(answer).toBe("turn_limit / έγινε το d");
  });

  it("goes on after a crash from the last finished step, and asks nobody twice", async () => {
    const script = `
      const one = await tools.agent({ task: "a", scope: ["a"] });
      const seen = await tools.check("a/x");
      const same = await tools.check("a/x");
      const two = await tools.agent({ task: "β", scope: ["β"] });
      return [one.text, seen.ok, same.ok, two.text].join(", ");`;
    let isGone = true;
    const act: Act = (errand, at, signal) => {
      if (isGone && task(errand.goal) === "β") throw new Error("the program is gone");
      return writer(errand, at, signal);
    };
    await expect(go(script, act)).rejects.toThrow("the program is gone");
    expect(team.commands.filter((command) => command === "a/x")).toHaveLength(2);
    isGone = false;
    team.takeOver();
    const { answer } = await go(script, act);
    expect(answer).toBe("έγινε το a, true, true, έγινε το β");
    expect(team.errands.map(({ goal }) => task(goal))).toEqual(["a", "β", "β"]);
    expect(team.commands.filter((command) => command === "a/x")).toHaveLength(2);
  });

  it("waits for agents that it has forgotten, and their work counts", async () => {
    const { answer } = await go(
      `tools.agent({ task: "a", scope: ["a"] }).catch(() => 0); await tools.check("α.txt");`,
      writer,
    );
    expect(site.accepted("a/x")).toBe("a");
    expect(answer).toContain("(accepted): a");
  });

  it("puts agents with a common place one after the other", async () => {
    let inside = 0;
    let most = 0;
    await go(
      `await Promise.all([1, 2, 3].map((n) => tools.agent({ task: "γράψε " + n, scope: ["Κοινό"] })));`,
      async ({ folder, goal }) => {
        inside += 1;
        most = Math.max(most, inside);
        await new Promise((next) => setTimeout(next, 30));
        put(folder, `Κοινό/${task(goal)}`, "x");
        inside -= 1;
        return done();
      },
    );
    expect(most).toBe(1);
    expect(site.accepted("Κοινό/γράψε 3")).toBe("x");
  });

  it("puts them one after the other also when the record is slow", async () => {
    const { append } = team.store;
    team.store.append = async (event) => {
      await new Promise((next) => setTimeout(next, 15));
      return append.call(team.store, event);
    };
    await go(
      `await Promise.all(["Κοινό", "κοινό/x", "a"].map((place) => tools.agent({ task: place, scope: [place] })));`,
      ({ folder, goal }) => {
        put(folder, `${task(goal)}/αρχείο`, "x");
        return done();
      },
    );
    const cards = team.board?.state.cards.map(({ card }) => card) ?? [];
    expect(cards.map(({ behind }) => behind)).toEqual([[], [cards[0]?.id], []]);
  });

  it("that breaks ends the task with its reason, and what was accepted stays", async () => {
    const { receipt } = await go(
      `await tools.agent({ task: "a", scope: ["a"] }); throw new Error("λάθος στο σενάριο");`,
      writer,
    );
    expect(receipt).toMatchObject({ terminal_state: "failed", state_reason: "script_failed" });
    expect(team.notes.join()).toContain("λάθος στο σενάριο");
    expect(site.accepted("a/x")).toBe("a");
  });

  it("reaches nothing but its three calls, and no place that the task does not have", async () => {
    team = new Team(site, { editable_scope: ["a"] });
    const { answer } = await go(
      `const said = [];
       for (const values of [{ task: "x", scope: ["../b"] }, { task: "x", scope: ["b"] }, { task: " " }, {}, null])
         said.push(await tools.agent(values).then(() => "?", (error) => String(error.message)));
       said.push([typeof process, typeof require, typeof fetch, typeof setTimeout].join());
       return said;`,
      writer,
    );
    const [outside, foreign, ...rest] = JSON.parse(answer);
    expect(outside).toContain("is no place in the project");
    expect(foreign).toContain("wants b, which this task may not change");
    expect(rest.slice(0, 3).every((text: string) => text.includes("agent needs a task"))).toBe(
      true,
    );
    expect(rest[3]).toBe("undefined,undefined,undefined,undefined");
    expect(team.errands).toEqual([]);
  });

  it("without an end is stopped with the task", async () => {
    const work = go("for (;;) await tools.check('α.txt' + Math.random());", writer);
    await new Promise((next) => setTimeout(next, 300));
    team.stop.abort();
    expect((await work).receipt.terminal_state).toBe("cancelled");
  });

  it("ends when something has an end that nobody knows", async () => {
    const { receipt } = await go(
      `await tools.agent({ task: "a", scope: ["a"] }); return "όλα καλά";`,
      () => ({ ...failed("effect_unknown"), outcome: "uncertain" }),
    );
    expect(receipt).toMatchObject({ terminal_state: "failed", state_reason: "effect_unknown" });
  });
});
