/** The first screen answers four questions without a key, and shows as a sign of life only what has a source (plan §14, H15). */
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { answersOf, hasPriceIn, vitalsOf } from "../../src/tui/first.ts";
import { DEFAULTS, preferencesOf, readTerminalSettings } from "../../src/tui/settings.ts";
import { receipt } from "./support/events.ts";
import { facts, quiet } from "./support/facts.ts";

const NOW = Date.parse("2026-01-01T12:10:09.000Z");
const text = (rows: ReturnType<typeof answersOf>, name: string) =>
  rows.find((row) => row.name === name)?.text ?? "";
const run = (more: object = {}) => ({
  run_id: "run-0123456789abcdef01234567",
  goal: "φτιάξε τα τεστ",
  state: "running",
  origin_id: "user",
  created_at: "2026-01-01T12:00:00.000Z",
  updated_at: "2026-01-01T12:00:09.000Z",
  ...more,
});

describe("the four answers", () => {
  it("are where, what it may do, what it does, and what proves the last result", () => {
    const rows = answersOf(facts(), NOW);
    expect(rows.map(({ name }) => name)).toEqual(["project", "may", "now", "last"]);
    expect(text(rows, "project")).toBe("έργο · branch main · 1 changed file");
    expect(text(rows, "may")).toBe(
      "ask: it asks before each change · the whole project · local/qwen, only on this computer · 1,000,000 tokens, 60 turns, 45 min",
    );
    expect(text(rows, "now")).toBe("nothing works and nothing waits");
    expect(text(rows, "last")).toBe("no run yet");
  });

  it("let no name of a folder or a branch act in the terminal", () => {
    const project = {
      ref: { project_id: "p", root: "/Users/example/x", display_name: "x\u001b]0;evil\u0007" },
      branch: "main\u202e",
      isGit: true,
      changed: [],
    };
    const kernel = new Error("no\u001b[2J");
    const known = facts({ project, kernel, modelProblem: null });
    const all = [...answersOf(known, NOW), ...vitalsOf(known)].map((row) => row.text).join("|");
    expect(all).toContain("x␛]0;evil␇ · branch main‹U+202E›");
    for (const sign of ["\u001b", "\u0007", "\u202e"]) expect(all).not.toContain(sign);
  });

  it("name what waits, with the words that go on", () => {
    const questions = [{ short_code: "ABCD-EFGH", approval: { summary: "npm test" } }];
    const open = [run(), run({ run_id: "run-ffff456789abcdef01234567", state: "reconciling" })];
    const now = text(answersOf(facts({ kernel: { ...quiet, questions, open } }), NOW), "now");
    expect(now).toContain("1 question waits for you: /approve ABCD-EFGH");
    expect(now).toContain("2 runs have not ended: φτιάξε τα τεστ");
    expect(now).toContain("/resume 0123456789ab");
  });

  it("have the receipt with its checks, and how to see the rest", () => {
    const last = { run: run({ state: "succeeded" }), receipt: receipt() };
    const row = answersOf(facts({ kernel: { ...quiet, last } }), NOW).at(-1);
    expect(row).toMatchObject({ name: "last", tone: "good" });
    expect(row?.text).toBe(
      "✓ succeeded 10 min ago: φτιάξε τα τεστ · 1 check passed · /review 0123456789ab",
    );
    const failed = receipt({
      terminal_state: "failed",
      checks: [
        { check_id: "tests", outcome: "failed", detail: "x" },
        { check_id: "goal", outcome: "missing", detail: "x" },
      ] as never,
    });
    const bad = answersOf(
      facts({ kernel: { ...quiet, last: { run: run({ state: "failed" }), receipt: failed } } }),
      NOW,
    ).at(-1);
    expect(bad?.text).toContain("✗ failed 10 min ago");
    expect(bad?.text).toContain("1 check failed, 1 not known");
    expect(bad?.tone).toBe("bad");
  });

  it("do not call a last run good that did nothing because nobody answered it", () => {
    const left = { state: "succeeded", state_reason: "answer_missing" };
    const last = { run: run(left), receipt: receipt({ checks: [] }) };
    const row = answersOf(facts({ kernel: { ...quiet, last } }), NOW).at(-1);
    expect(row?.tone).toBe("warn");
    expect(row?.text).toMatch(/^\? not done: a question had no yes 10 min ago: /u);
  });

  it("say what is missing when no model is set up, and offer only what is there", () => {
    const none = facts({ model: null, modelProblem: "no model is chosen yet", kernel: null });
    const rows = answersOf(none, NOW);
    expect(text(rows, "may")).toBe("nothing yet: no model is chosen yet");
    expect(text(rows, "now")).toContain("/models find");
    expect(text(rows, "now")).not.toContain("demo");
    expect(rows.some(({ name }) => name === "last")).toBe(false);
    const withDemo = answersOf({ ...none, demo: "bash scripts/demo.sh" }, NOW);
    expect(text(withDemo, "now")).toContain("bash scripts/demo.sh");
  });

  it("do not call a model of another place local, nor a cost without a price limited", () => {
    const far = { name: "cloud/x", isLocal: false, info: { contextWindow: 1 } };
    const may = text(answersOf(facts({ model: far }), NOW), "may");
    expect(may).toContain("cloud/x, NOT only on this computer");
    expect(may).toContain("$1");
  });

  it("name the limit of money for a model of this computer with a price, because its server may ask somebody who takes money", () => {
    const local = { name: "local/qwen", isLocal: true };
    const price = { inputPerMtok: 1, outputPerMtok: 2 };
    const place = { ...local, model: local.name } as never;
    for (const [given, isCounted] of [
      [null, false],
      [price, true],
    ] as const) {
      const now = facts({ model: { ...local, info: { contextWindow: 1, price: given } } });
      expect(text(answersOf(now, NOW), "may").includes("$1")).toBe(isCounted);
      expect(hasPriceIn({ facts: now, place })).toBe(isCounted);
    }
    // The task on the screen can have another model than the next one gets. The screen has no price for it, so it names none.
    const other = facts({
      model: { ...local, name: "local/b", info: { contextWindow: 1, price } },
    });
    expect(hasPriceIn({ facts: other, place })).toBe(false);
  });

  it("say that nobody has asked the kernel yet, not that nothing waits", () => {
    const rows = answersOf(facts({ kernel: "asking" }), NOW);
    expect(text(rows, "now")).toBe("asking the kernel …");
    expect(rows.some(({ name }) => name === "last")).toBe(false);
  });
});

describe("the signs of life", () => {
  it("are the ones that have a source, and no others", () => {
    const rows = vitalsOf(facts());
    expect(rows.map(({ name }) => name)).toEqual([
      ...["kernel", "ring 0", "model", "context", "parts", "plugins", "daemon"],
    ]);
    expect(text(rows, "kernel")).toBe("works, version 0.1.0 · no question waits");
    expect(text(rows, "ring 0")).toBe("sealed · it changes nothing of itself");
    expect(text(rows, "context")).toBe("reads 128,000 tokens at once · counts are estimates");
    expect(text(rows, "parts")).toBe("2 skills · 1 command · 1 of 2 hooks approved");
    expect(text(rows, "plugins")).toBe("none in use · no job");
    expect(text(rows, "daemon")).toBe("does not run · WhatsApp is off");
    // Before the kernel has said it, nobody knows it.
    const asking = vitalsOf(facts({ kernel: "asking" })).map(({ name }) => name);
    expect(asking).toEqual(["kernel", "model", "context", "parts"]);
  });

  const lasting = (more: object, channel: object = {}) => ({
    ...quiet,
    plugins: 2,
    lasting: { ...quiet.lasting, ...more, channel: { ...quiet.lasting.channel, ...channel } },
  });
  const lastingRows = (more: object, channel?: object) =>
    vitalsOf(facts({ kernel: lasting(more, channel) }));

  it("have the plugins in use, the jobs and the next one, whose name cannot act in the terminal", () => {
    const next = { name: "Χάπια\u001b[2J", at: "2026-01-02 08:00" };
    const rows = lastingRows({ isRunning: true, jobs: 3, on: 2, next });
    expect(text(rows, "plugins")).toMatch(
      /^2 in use · 3 jobs, 1 off, next: Χάπια\S*\[2J at 2026-01-02 08:00$/u,
    );
    expect(text(rows, "plugins")).not.toContain("\u001b");
  });

  it("warn when a job waits for a program that does not run, and when the channel brings nobody anything", () => {
    const next = { name: "Χάπια", at: "2026-01-02 08:00" };
    const row = (more: object, channel?: object) =>
      lastingRows(more, channel).find(({ name }) => name === "daemon");
    const stopped = row({ jobs: 1, on: 1, next });
    expect(stopped).toMatchObject({ tone: "warn" });
    expect(stopped?.text).toMatch(/^does not run, so no job begins by itself: \S+ daemon start · /);
    expect(row({ isRunning: true, jobs: 1, on: 1, next })).toEqual({
      ...{ name: "daemon", text: "works · WhatsApp is off" },
    });
    const works = row({ isRunning: true }, { isOn: true, hasPhone: true, isRunning: true });
    expect(works).toEqual({ name: "daemon", text: "works · WhatsApp works" });
    for (const [channel, said] of [
      [{ hasPhone: false, isRunning: true }, "WhatsApp is on, and no phone is paired"],
      [{ hasPhone: null, isRunning: false }, "WhatsApp is on, and its plugin is not here"],
      [{ hasPhone: true, isRunning: false }, "WhatsApp is on, and the daemon does not keep it"],
    ] as const)
      expect(row({ isRunning: true }, { isOn: true, ...channel })).toEqual({
        ...{ name: "daemon", text: `works · ${said}`, tone: "warn" },
      });
  });

  it("say why Ring 0 is not sealed, and what may change", () => {
    const kernel = { ...quiet, unsealed: "changed: a/b.rs", isEvolving: true };
    const ring = vitalsOf(facts({ kernel })).find(({ name }) => name === "ring 0");
    expect(ring).toMatchObject({
      tone: "warn",
      text: "NOT sealed (changed: a/b.rs) · evolution is on",
    });
  });

  it("have the measured error of the counts, when there is one", () => {
    const rows = vitalsOf(facts({ kernel: { ...quiet, countingError: 0.0123 } }));
    expect(text(rows, "context")).toContain("counts are 1.2% off");
  });

  it("say that no kernel was started", () => {
    const rows = vitalsOf(facts({ kernel: null, model: null, modelProblem: "none" }));
    expect(text(rows, "kernel")).toBe("not started: nothing needs it yet");
    expect(rows.some(({ name }) => name === "ring 0")).toBe(false);
  });
});

describe("the settings of the interface", () => {
  const given = { noBanner: false, plain: false };

  it("come from the file, the environment and the options", () => {
    expect(preferencesOf(given, {}, DEFAULTS)).toEqual({
      hasArt: true,
      isStill: false,
      mouse: true,
    });
    expect(preferencesOf({ ...given, noBanner: true }, {}, DEFAULTS).hasArt).toBe(false);
    expect(preferencesOf(given, { REDUCED_MOTION: "1" }, DEFAULTS).isStill).toBe(true);
    expect(preferencesOf(given, { REDUCED_MOTION: "0" }, DEFAULTS).isStill).toBe(false);
    const file = { banner: false, reduced_motion: true, mouse: false };
    expect(preferencesOf(given, {}, file)).toEqual({ hasArt: false, isStill: true, mouse: false });
  });

  it("are refused as a whole when a word means nothing", async () => {
    const home = await mkdtemp(join(tmpdir(), "set-"));
    try {
      expect(await readTerminalSettings(home)).toEqual(DEFAULTS);
      const { mkdir, writeFile } = await import("node:fs/promises");
      await mkdir(join(home, "config"));
      const file = join(home, "config", "terminal.json");
      await writeFile(file, '{"reduced_motion": true}');
      expect(await readTerminalSettings(home)).toEqual({ ...DEFAULTS, reduced_motion: true });
      for (const wrong of ['{"banner": "no"}', '{"colour": true}', "[]", "{"]) {
        await writeFile(file, wrong);
        await expect(readTerminalSettings(home)).rejects.toThrow("config/terminal.json");
      }
    } finally {
      await rm(home, { recursive: true });
    }
  });
});
