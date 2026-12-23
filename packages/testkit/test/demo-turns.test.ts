/**
 * A turn that breaks off must not act (plan H4.4). The demo plays its cassette through its own small
 * agent, so it needs the same care as the real loop.
 */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createSyntheticWorld, type SyntheticWorld } from "../src/world/world.ts";
import {
  brokenChecks,
  payloads,
  playStory,
  type RawTurn,
  rawCassette,
  TURN,
  turnAt,
} from "./demo-support.ts";

let world: SyntheticWorld;

beforeEach(async () => {
  world = await createSyntheticWorld();
});

afterEach(async () => {
  await world.cleanup();
});

describe("a turn that did not arrive whole", () => {
  const paginate = (): string =>
    readFileSync(join(world.projects.workNotes.root, "src/paginate.js"), "utf8");

  it.each([
    ["was cut", (turn: RawTurn) => Object.assign(turn, { finish: "cut" }), "ERR_TURN_CUT"],
    [
      "is an HTTP 500",
      (turn: RawTurn) => Object.assign(turn, { chunks: [], finish: { error: { status: 500 } } }),
      "ERR_TURN_FAILED",
    ],
  ])("that %s runs no tool, and the score fails", async (_title, change, code) => {
    const cassette = rawCassette("correct");
    change(turnAt(cassette, TURN.edit));
    const { events, score } = await playStory(world, cassette);
    expect(paginate()).toContain("start + size - 1");
    expect(payloads(events, "error")).toEqual([{ code, turn: TURN.edit }]);
    expect(score.reasons).toContain("FIX_NOT_APPLIED");
  });

  it.each([
    [
      "ended at the length limit",
      (turn: RawTurn) => Object.assign(turn, { finish: "length" }),
      "ERR_TOOL_INCOMPLETE",
    ],
    [
      "ended without the signal for tool calls",
      (turn: RawTurn) => Object.assign(turn, { finish: "stop" }),
      "ERR_TOOL_INCOMPLETE",
    ],
    [
      "uses one call ID for two calls",
      (turn: RawTurn) => turn.chunks.push(...turn.chunks),
      "ERR_TOOL_DUPLICATE_ID",
    ],
    [
      "uses the call ID of an earlier turn",
      (turn: RawTurn) => Object.assign(turn.chunks[0] ?? {}, { id: "call-3" }),
      "ERR_TOOL_DUPLICATE_ID",
    ],
    [
      "gives one JSON key twice",
      (turn: RawTurn) => {
        const text = String(turn.chunks.find((chunk) => chunk.type === "tool_args")?.text);
        const [first, ...rest] = turn.chunks.filter((chunk) => chunk.type === "tool_args");
        Object.assign(first ?? {}, { text: text.replace("{", '{"path":"README.md",') });
        turn.chunks = [turn.chunks[0] ?? {}, first ?? {}, ...rest];
      },
      "ERR_TOOL_ARGS",
    ],
  ])("that %s changes nothing, and the agent is told why", async (_title, change, code) => {
    const cassette = rawCassette("correct");
    change(turnAt(cassette, TURN.edit));
    const { events, score } = await playStory(world, cassette);
    expect(paginate()).toContain("start + size - 1");
    const refused = payloads(events, "tool_result").filter((item) => item.tool === "edit_file");
    expect(refused.length).toBeGreaterThan(0);
    for (const item of refused)
      expect(item).toMatchObject({ ok: false, text: expect.stringMatching(`^${code}`) });
    expect(score.reasons).toContain("FIX_NOT_APPLIED");
  });

  it("is asked for again, and the work goes on; its unknown cost stays unknown", async () => {
    const cassette = rawCassette("correct");
    const cut = structuredClone(turnAt(cassette, TURN.edit));
    cassette.turns.splice(TURN.edit, 0, { ...cut, finish: "cut" });
    const { story, score } = await playStory(world, cassette);
    expect(brokenChecks(story)).toEqual([]);
    expect(score.grade).toBe("pass");
    expect(story.cost).toMatchObject({ input: null, fresh: null, cached: null, output: null });
  });

  it("three times in a row ends the run", async () => {
    const cassette = rawCassette("correct");
    const cut: RawTurn = { chunks: [], finish: "cut" };
    cassette.turns.splice(TURN.edit, 0, cut, cut, cut);
    await expect(playStory(world, cassette)).rejects.toMatchObject({ code: "ERR_DEMO_PROVIDER" });
    expect(existsSync(join(world.root, "run", "receipt.json"))).toBe(false);
  });

  it("is not taken as the summary or as an answer", async () => {
    const cassette = rawCassette("correct");
    const answer = turnAt(cassette, TURN.answerB);
    cassette.turns.splice(TURN.answerB, 0, { ...answer, finish: "length" });
    const summary = turnAt(cassette, TURN.followUp);
    cassette.turns.splice(TURN.followUp, 0, { ...summary, finish: "cut" });
    const { story, events } = await playStory(world, cassette);
    expect(payloads(events, "error").map((item) => item.code)).toEqual([
      "ERR_TURN_INCOMPLETE",
      "ERR_TURN_CUT",
    ]);
    expect(brokenChecks(story)).toEqual([]);
  });
});
