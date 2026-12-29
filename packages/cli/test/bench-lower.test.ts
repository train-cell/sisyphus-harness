/** `bench lower`: the owner takes a level away from a model, with a reason. Only a new measurement gives one back (plan Appendix J3). */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { EXIT } from "../src/exit.ts";
import { Exams, HANGS } from "./support/exams.ts";
import { strong } from "./support/student.ts";

const SEED = "7c".repeat(32);
const NAME = "here/lower:1b";
const REASON = "όχι: δεν το θέλω ακόμα";
let exams: Exams;

/** The models of this file all answer from the one server of the strong model, so each test sees the same version. */
const provider = (ids: readonly string[]) => ({
  id: "here",
  dialect: "openai",
  base_url: `${exams.model.url}/v1`,
  models: ids.map((id) => ({ id, context_window: 128_000 })),
});

beforeAll(async () => {
  exams = await Exams.open(SEED);
  await exams.play(strong, "lower:1b");
  // One real measurement gives the level 2 that the tests take away.
  const said = await exams.bench(["--json"]);
  expect(said.exit, said.err).toBe(0);
  expect(await exams.levelNow()).toMatchObject({ level: 2, reason: "measured" });
}, HANGS);
afterAll(async () => {
  // Whatever happened: no project of an exercise is left, and nobody has a result of it.
  expect(await exams.endOfTest()).toEqual([]);
  await exams.close();
});

describe("bench lower", () => {
  it("refuses a missing or wrong level and reason before anything is asked", async () => {
    const wrong = [
      { words: [NAME, "3", "--reason", REASON], says: "0, 1 or 2" },
      { words: [NAME, "one", "--reason", REASON], says: "0, 1 or 2" },
      { words: [NAME, "1"], says: "--reason" },
      { words: [NAME, "1", "--reason", "  "], says: "1 and 500 letters" },
      { words: [NAME, "1", "--reason", "ä".repeat(501)], says: "1 and 500 letters" },
    ];
    for (const { words, says } of wrong) {
      const said = await exams.shop.cli(["bench", "lower", ...words]);
      expect(said.exit, words.join(" ")).toBe(EXIT.invalidRequest);
      expect(said.err, words.join(" ")).toContain(says);
    }
    expect(await exams.levelNow()).toMatchObject({ level: 2, reason: "measured" });
  });

  it("takes a level away with its reason, and says how it gets it back", async () => {
    // Forty columns, no colour: the words are wrapped and nothing is coloured.
    const env = { ...exams.shop.env, NO_COLOR: "1" };
    const said = await exams.shop.cli(["bench", "lower", NAME, "1", "--reason", REASON], {
      env,
      columns: 40,
      isTerminal: true,
    });
    expect(said.exit, said.err).toBe(0);
    expect(said.out).toContain("level 1");
    expect(said.out).toContain(REASON);
    expect(said.out).toContain(`bench model ${NAME}`);
    expect(said.out).not.toContain("\u001b[");
    expect(Math.max(...said.out.split("\n").map((line) => line.length))).toBeLessThanOrEqual(40);
    expect(await exams.levelNow()).toMatchObject({ level: 1, reason: "lowered" });
    expect((await exams.shop.cli(["models"])).out).toContain("level 1");
  });

  it("does not raise a level, and does not take a level that is not lower", async () => {
    const down = await exams.shop.cli([
      "bench",
      "lower",
      NAME,
      "0",
      "--reason",
      "Ποτέ ξανά",
      "--json",
    ]);
    expect(down.exit, down.err).toBe(0);
    expect(down.json()).toMatchObject({ level: 0, reason: "lowered" });
    for (const level of ["0", "1", "2"]) {
      const refused = await exams.shop.cli(["bench", "lower", NAME, level, "--reason", REASON]);
      expect(refused.exit, level).toBe(EXIT.invalidRequest);
      expect(refused.err, level).toContain("level 0");
      expect(refused.err, level).toContain(`bench model ${NAME}`);
    }
    expect(await exams.levelNow()).toMatchObject({ level: 0, reason: "lowered" });
  });

  it("has no level to take away from a model that nobody has measured", async () => {
    exams.shop.models({ default: NAME, providers: [provider(["lower:1b", "fresh:1b"])] });
    try {
      const said = await exams.shop.cli([
        "bench",
        "lower",
        "here/fresh:1b",
        "0",
        "--reason",
        REASON,
      ]);
      expect(said.exit, said.err).toBe(EXIT.invalidRequest);
      expect(said.err).toContain("not been measured");
      expect(said.err).toContain("bench model here/fresh:1b");
    } finally {
      exams.shop.models({ default: NAME, providers: [provider(["lower:1b"])] });
    }
  });

  it("names the models that are set up for a name that is none, and the next step when none is", async () => {
    const unknown = await exams.shop.cli(["bench", "lower", "here/nope", "0", "--reason", REASON]);
    expect(unknown.exit, unknown.err).toBe(EXIT.invalidRequest);
    expect(unknown.err).toContain("here/nope");
    expect(unknown.err).toContain(NAME);
    exams.shop.models({ default: null, providers: [] });
    try {
      const none = await exams.shop.cli(["bench", "lower", NAME, "0", "--reason", REASON]);
      expect(none.exit, none.err).toBe(EXIT.unavailable);
      expect(none.err).toContain("models find");
    } finally {
      exams.shop.models({ default: NAME, providers: [provider(["lower:1b"])] });
    }
  });
});
