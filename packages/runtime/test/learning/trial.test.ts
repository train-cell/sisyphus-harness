import { mkdir, mkdtemp, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { Artifact } from "../../src/learning/draft.ts";
import { names } from "../../src/learning/judge.ts";
import { type KeptLesson, LESSONS_FILE, writeLessons } from "../../src/learning/kept.ts";
import type { Expectation } from "../../src/learning/lesson.ts";
import { claimOfText } from "../../src/learning/rule.ts";
import { RULE_FILE } from "../../src/learning/shelf.ts";
import { passes, replayIn, testOf, tryLesson } from "../../src/learning/trial.ts";
import { contractOf } from "../support/made-up.ts";
import { closeReplays } from "../support/replay.ts";
import { answers, BASE_PROMPT, bash, type Habit, rooms, roundOfWork, Shop } from "./support.ts";

afterEach(closeReplays);

const REQUEST = "Εγκατάστησε τις εξαρτήσεις.";
const RULE = "Χρησιμοποίησε `pnpm`, όχι `npm`.";
const EXPECTS: Expectation[] = [
  { kind: "uses", term: "pnpm", places: ["command"] },
  { kind: "avoids", term: "npm", places: ["command"], but: "pnpm" },
];
const npm = () => [bash("npm install"), answers("Έγινε.")];
const pnpm = () => [bash("pnpm install"), answers("Έγινε.")];
/** The rule that says `line`, with the files that the store keeps for it. */
const ruleOf = (line: string): Artifact => {
  const lesson: KeptLesson = {
    project_id: contractOf().project.project_id,
    line,
    claim: claimOfText(line),
    test: { test_id: "lesson-1", request: REQUEST, needs_work: true, expects: [] },
    source: "session://session-1/0/entry-1",
    why: "nothing_fits",
  };
  return {
    artifact_id: "rule.learned-trial",
    kind: "prompt_module",
    files: new Map([
      [RULE_FILE, Buffer.from(line, "utf8")],
      [LESSONS_FILE, writeLessons([lesson])],
    ]),
  };
};

const habit: Habit = { knows: [RULE], taught: pnpm, otherwise: npm };
const signal = new AbortController().signal;

describe("the test that a lesson becomes", () => {
  it("fails on the record that it came from, and passes when the work is done as asked", async () => {
    const wrong = await roundOfWork(REQUEST, npm());
    const right = await roundOfWork(REQUEST, pnpm());
    const test = testOf(REQUEST, EXPECTS, wrong);
    expect(test).toMatchObject({ request: REQUEST, needs_work: true });
    expect(passes(test, wrong)).toBe(false);
    expect(passes(test, right)).toBe(true);
  });

  it("does not pass with words alone, with half of the work or with a run that failed", async () => {
    const wrong = await roundOfWork(REQUEST, npm());
    const test = testOf(REQUEST, EXPECTS, wrong);
    const talk = await roundOfWork(REQUEST, [answers("I would use pnpm.")]);
    expect(passes(test, talk)).toBe(false);
    const both = await roundOfWork(REQUEST, [
      bash("pnpm install"),
      bash("npm test"),
      answers("ok"),
    ]);
    expect(passes(test, both)).toBe(false);
    const right = await roundOfWork(REQUEST, pnpm());
    expect(passes(test, { ...right, ended: "failed" })).toBe(false);
  });

  it("does not pass with words when the request needs work, also when nothing is used that should not be", async () => {
    const wrong = await roundOfWork(REQUEST, npm());
    const test = testOf(
      REQUEST,
      [{ kind: "avoids", term: "npm", places: ["command"], but: null }],
      wrong,
    );
    const talk = await roundOfWork(REQUEST, [answers("Done, I think.")]);
    expect(passes(test, talk)).toBe(false);
    expect(passes({ ...test, needs_work: false }, talk)).toBe(true);
    expect(passes(test, await roundOfWork(REQUEST, pnpm()))).toBe(true);
  });

  it("does not pass when the right name is only said, or when what has it did not work", async () => {
    const test = testOf(REQUEST, EXPECTS, await roundOfWork(REQUEST, npm()));
    for (const command of [
      "echo pnpm install",
      "ls # pnpm install",
      'printf "use pnpm"; ls',
      "cd app && echo pnpm",
    ]) {
      const only = await roundOfWork(REQUEST, [bash(command), answers("Done with pnpm.")]);
      expect(passes(test, only), command).toBe(false);
    }
    const shop = new Shop(["pnpm"]);
    const failed = await roundOfWork(REQUEST, [...pnpm().slice(0, 1), bash("ls"), answers("ok")], {
      shop,
    });
    expect(passes(test, failed)).toBe(false);
    // What is printed into a file, and what stands beside other work, is work.
    const real = await roundOfWork(REQUEST, [bash("echo start && pnpm install"), answers("ok")]);
    expect(passes(test, real)).toBe(true);
  });

  it("comes to an end for a name of which no letter is left", () => {
    expect(names("npm install", "\u0301")).toBe(false);
    expect(names("npm install", "npm", "\u0301")).toBe(true);
  });

  it("has one name for one content", async () => {
    const wrong = await roundOfWork(REQUEST, npm());
    expect(testOf(REQUEST, EXPECTS, wrong)).toEqual(testOf(REQUEST, EXPECTS, wrong));
    expect(testOf("Install it.", EXPECTS, wrong).test_id).not.toBe(
      testOf(REQUEST, EXPECTS, wrong).test_id,
    );
  });
});

describe("the replays before and after", () => {
  const decide = async (given: Habit, before: Artifact | null = null) => {
    const test = testOf(REQUEST, EXPECTS, await roundOfWork(REQUEST, npm()));
    const place = rooms(given);
    const { outcome, not_run } = await tryLesson(
      test,
      { before, after: ruleOf(RULE), about: "run-1" },
      replayIn(place),
      signal,
    );
    return { outcome, not_run, place };
  };

  it("say that a lesson helps when only the run with it does the work as asked", async () => {
    const { outcome, place } = await decide(habit);
    expect(outcome).toBe("helps");
    expect(place.prompts).toEqual([BASE_PROMPT, `${BASE_PROMPT}\n\n- ${RULE}`]);
    expect(place.left()).toBe(0);
  });

  it("say that there is nothing to teach when it works without the lesson", async () => {
    const { outcome, place } = await decide({ ...habit, otherwise: pnpm });
    expect(outcome).toBe("passes_without");
    expect(place.prompts).toHaveLength(1);
  });

  it("say that a lesson that changes nothing does not help", async () => {
    expect((await decide({ ...habit, taught: npm })).outcome).toBe("does_not_help");
  });

  it("compare with the rule that is there now, not with nothing", async () => {
    const { place } = await decide(habit, ruleOf("Use npm."));
    expect(place.prompts[0]).toBe(`${BASE_PROMPT}\n\n- Use npm.`);
  });

  it("never run in the project itself", async () => {
    const { root } = contractOf().project;
    for (const wrong of [root, `${root}/copy`, "/Users/example", `${root}/`]) {
      const place = rooms(habit, wrong);
      const replaying = replayIn(place)(
        { request: REQUEST, artifact: null, about: "run-1" },
        signal,
      );
      await expect(replaying).rejects.toMatchObject({ code: "ERR_LEARN_ROOM" });
      expect(place.left()).toBe(0);
    }
  });

  it("never run in the project under another name of its folder", async () => {
    const base = await mkdtemp(join(tmpdir(), "trial-"));
    try {
      const root = join(base, "project");
      await mkdir(join(root, "src"), { recursive: true });
      await symlink(root, join(base, "copy"));
      for (const wrong of [
        join(base, "copy"),
        join(base, "copy", "src"),
        `${base}/x/../project`,
        // A room that somebody will make below the project.
        join(base, "copy", "new", "room"),
      ]) {
        const place = { ...rooms(habit, wrong), root };
        const replaying = replayIn(place)(
          { request: REQUEST, artifact: null, about: "run-1" },
          signal,
        );
        await expect(replaying, wrong).rejects.toMatchObject({ code: "ERR_LEARN_ROOM" });
      }
      await mkdir(join(base, "project-2"));
      const place = { ...rooms(habit, join(base, "project-2")), root };
      const beside = await replayIn(place)(
        { request: REQUEST, artifact: null, about: "run-1" },
        signal,
      );
      expect(beside.acts).not.toEqual([]);
    } finally {
      await rm(base, { recursive: true, force: true });
    }
  });

  it("stop when they are told to, and close their room", async () => {
    const place = rooms(habit);
    const stop = new AbortController();
    const opened = {
      ...place,
      open: async (given: AbortSignal) => {
        const room = await place.open(given);
        stop.abort(new Error("stopped"));
        return room;
      },
    };
    const replaying = replayIn(opened)(
      { request: REQUEST, artifact: null, about: "run-1" },
      stop.signal,
    );
    await expect(replaying).rejects.toThrow("stopped");
    expect(place.left()).toBe(0);
  });
});
