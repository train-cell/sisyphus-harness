/**
 * An arm that gives the same pieces to one agent or to several (plan §11.6 E5). The program, its kernel, git and the copies of the project are
 * real. stands in: the played model, for a real one, which would cost money.
 */
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { takeOver, wordsFor } from "../../../../evals/experiments/lib/parts.ts";
import { args, call, calls, says, text } from "../../../runtime/test/support/replay.ts";
import { type Attempt, attempt, experiments, leftBy, removeFolders, runArm } from "./support.ts";

afterEach(removeFolders);

const PIECES = [
  "α/ένα.txt: γράψε ένα",
  "b/two.txt: write two",
  "c/three.txt: write three",
  "d/four.txt: write four",
];

describe("the shares of the agents", () => {
  it.each([
    [1, ["--single"]],
    [
      2,
      [
        ...["--part", "α/ένα.txt, b/two.txt: γράψε ένα; write two"],
        ...["--part", "c/three.txt, d/four.txt: write three; write four"],
      ],
    ],
    [4, PIECES.flatMap((piece) => ["--part", piece])],
  ])("%i of them get all pieces, each the same number", (workers, words) => {
    expect(wordsFor(PIECES, workers)).toEqual(words);
  });

  it("name a file once that has two pieces, and keep a colon in the words", () => {
    expect(wordsFor(["a.py: set x: 1", "a.py: set y"], 2)).toEqual([
      ...["--part", "a.py: set x: 1", "--part", "a.py: set y"],
    ]);
    expect(wordsFor(["a.py: x", "a.py: y", "b.py: z", "b.py: w"], 2)[1]).toBe("a.py: x; y");
  });

  it.each([
    [["a.py: x", "b.py: y", "c.py: z"], 2],
    [[], 2],
    [["no place", "b.py: y"], 2],
  ])("are refused when they are not the same for everybody", (pieces, workers) => {
    expect(() => wordsFor(pieces, workers)).toThrow(/pieces are not the same|no PATH: WHAT/);
  });
});

const git = ({ work, env }: Attempt, ...words: string[]) =>
  execFileSync("git", ["-C", work, "-c", "user.name=t", "-c", "user.email=t", ...words], {
    ...{ env, encoding: "utf8" },
  });

describe("the work of several agents", () => {
  it("is taken over like any branch, and what does not fit is counted and changes nothing", () => {
    const place = attempt({ "a.txt": "one\n", "β.txt": "δύο\n" });
    git(place, "switch", "--quiet", "-c", "theirs");
    writeFileSync(join(place.work, "a.txt"), "theirs\n");
    writeFileSync(join(place.work, "β.txt"), "δικά τους\n");
    git(place, "commit", "--quiet", "-am", "theirs");
    git(place, "switch", "--quiet", "main");
    expect(takeOver(place.work, place.env, "theirs")).toBe(0);
    expect(readFileSync(join(place.work, "β.txt"), "utf8")).toBe("δικά τους\n");
    git(place, "reset", "--quiet", "--hard", "HEAD~1");
    writeFileSync(join(place.work, "a.txt"), "mine\n");
    writeFileSync(join(place.work, "β.txt"), "δικό μου\n");
    git(place, "commit", "--quiet", "-am", "mine");
    expect(takeOver(place.work, place.env, "theirs")).toBe(2);
    expect(readFileSync(join(place.work, "a.txt"), "utf8")).toBe("mine\n");
    expect(git(place, "status", "--porcelain")).toBe("");
  });

  it("is not lost in silence when git refuses it for another reason", () => {
    const place = attempt({ "a.txt": "one\n" });
    git(place, "switch", "--quiet", "-c", "theirs");
    writeFileSync(join(place.work, "new.txt"), "theirs\n");
    git(place, "add", ".");
    git(place, "commit", "--quiet", "-m", "theirs");
    git(place, "switch", "--quiet", "main");
    // A file that nobody has committed lies where a file of the branch belongs.
    writeFileSync(join(place.work, "new.txt"), "somebody else\n");
    expect(() => takeOver(place.work, place.env, "theirs")).toThrow(/could not be taken over/);
    expect(() => takeOver(place.work, place.env, "nowhere")).toThrow(/could not be taken over/);
    expect(readFileSync(join(place.work, "new.txt"), "utf8")).toBe("somebody else\n");
  });
});

const at = (contains: string, turn: object) => ({ ...turn, when: { contains } });
const write = (path: string, body: string) =>
  calls(call("c1", "write"), args({ path, text: body }));
const GOAL = "Γράψε δύο αρχεία.";

function own(turns: readonly object[], task: object = {}): string {
  return experiments({
    prompt: GOAL,
    turns: { played: turns },
    arms: Object.fromEntries(
      [1, 2].map((workers) => [`w${workers}`, { workers, flags: ["orchestration.parallel"] }]),
    ),
    played: { sent_to: "a played provider" },
    task: { parts: PIECES.slice(0, 2), ...task },
  });
}

describe("an arm with pieces", { timeout: 240_000 }, () => {
  const SAME = [
    at("[part] γράψε ένα\n", write("α/ένα.txt", "ένα\n")),
    at("[part] write two\n", write("b/two.txt", "two\n")),
    at("[part] ", says(text("Έτοιμο."))),
    at("[part] ", says(text("Done."))),
    at("[alone]\n", write("α/ένα.txt", "ένα\n")),
    at("[alone]\n", write("b/two.txt", "two\n")),
    at("[alone]\n", says(text("Και τα δύο."))),
  ];

  it.each([
    ["w1", 0, 3],
    ["w2", 2, 4],
  ])(
    "does the same work with %s, and once more with everything warm",
    async (arm, helpers, turns) => {
      const place = attempt({ "README.md": "x\n" });
      const here = own(SAME, { warm: true });
      const done = await runArm({ here, arm, prompt: GOAL, at: place });
      expect([done.exit, done.err.split("\n").filter((line) => line.startsWith("arm:"))]).toEqual([
        0,
        [],
      ]);
      expect(readFileSync(join(place.work, "α/ένα.txt"), "utf8")).toBe("ένα\n");
      expect(readFileSync(join(place.work, "b/two.txt"), "utf8")).toBe("two\n");
      expect(git(place, "status", "--porcelain", "--untracked-files=no")).toBe("");
      // The time of the second go is told, and nothing else of it is counted.
      expect(done.account).toMatchObject({
        helpers,
        turns,
        models: { played: { requests: turns } },
      });
      expect(done.account?.more).toMatchObject({ workers: Number(arm.slice(1)), conflicts: 0 });
      if (done.account === null) throw new Error("there is no account");
      const { more, begin_ms, end_ms } = done.account;
      expect(Number(more.warm_ms)).toBeGreaterThan(0);
      // It is time of the experiment, and not of the Arena that waits for it.
      expect(begin_ms + end_ms).toBeGreaterThan(Number(more.warm_ms));
      expect(Number(done.account?.more.memory_mb)).toBeGreaterThan(20);
      expect(leftBy(place)).toEqual([]);
    },
  );

  it("takes nothing of a part that was given up, and one agent does the rest", async () => {
    // Both files have to be there, or none. So no part passes by itself.
    const check =
      "{ test -f α/ένα.txt && test -f b/two.txt; } || { test ! -e α/ένα.txt && test ! -e b/two.txt; }";
    const place = attempt({ "README.md": "x\n" });
    const here = own(
      [
        at("[part] γράψε ένα\n", write("α/ένα.txt", "μισό\n")),
        at("[part] write two\n", write("b/two.txt", "half\n")),
        ...Array.from({ length: 16 }, () => at("[part] ", says(text("Έτοιμο.")))),
        at("[rest]\n", write("α/ένα.txt", "ένα\n")),
        at("[rest]\n", write("b/two.txt", "two\n")),
        at("[rest]\n", says(text("Τα έκανα όλα."))),
      ],
      { checks: [check] },
    );
    const done = await runArm({ here, arm: "w2", prompt: GOAL, at: place });
    expect([done.exit, done.err.split("\n").filter((line) => line.startsWith("arm:"))]).toEqual([
      0,
      [],
    ]);
    expect(readFileSync(join(place.work, "α/ένα.txt"), "utf8")).toBe("ένα\n");
    expect(readFileSync(join(place.work, "b/two.txt"), "utf8")).toBe("two\n");
    // Two parts, each tried twice, and the one who did the rest.
    expect(done.account?.helpers).toBe(5);
    expect(done.account?.more).not.toHaveProperty("warm_ms");
    expect(leftBy(place)).toEqual([]);
  });
});
