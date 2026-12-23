import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { fixedClock } from "../src/demo/clock.ts";
import { expectedFiles } from "../src/demo/run-demo.ts";
import type { RunEvent } from "../src/demo/run-log.ts";
import { type Score, scoreRun } from "../src/demo/score.ts";
import { runStory, type StoryOptions, type StoryResult } from "../src/demo/story.ts";
import { createMockGateway } from "../src/gateway/mock-gateway.ts";
import { parseCassette } from "../src/replay/cassette.ts";
import type { SyntheticWorld } from "../src/world/world.ts";

export const DATA = fileURLToPath(new URL("../../../evals/dev/demo", import.meta.url));

/** A turn as the cassette file has it. */
export interface RawTurn {
  when?: Record<string, unknown>;
  chunks: Array<Record<string, unknown>>;
  finish: unknown;
  usage?: Record<string, unknown>;
}

export interface RawCassette {
  turns: RawTurn[];
  price?: Record<string, unknown>;
  [key: string]: unknown;
}

export function rawCassette(name: "correct" | "worse"): RawCassette {
  return JSON.parse(readFileSync(join(DATA, "cassettes", `${name}.json`), "utf8")) as RawCassette;
}

export function callTurn(id: string, name: string, args: unknown): RawTurn {
  const text = typeof args === "string" ? args : JSON.stringify(args);
  return {
    chunks: [
      { type: "tool_call", id, name },
      { type: "tool_args", text },
    ],
    finish: "tool_use",
  };
}

export interface Played {
  story: StoryResult;
  events: RunEvent[];
  runDir: string;
  score: Score;
}

/** Plays a cassette in a world, and scores it from the files that the run has left. */
export async function playStory(
  world: SyntheticWorld,
  raw: RawCassette,
  extra: Partial<StoryOptions> = {},
): Promise<Played> {
  const runDir = join(world.root, "run");
  const story = await runStory({
    cassette: parseCassette(raw),
    world,
    gateway: createMockGateway(),
    runDir,
    clock: fixedClock("2026-01-05T10:00:00Z"),
    runId: "test-run",
    sessionId: "test-session",
    ...extra,
  });
  const events = readFileSync(join(runDir, "events.jsonl"), "utf8")
    .split("\n")
    .filter((line) => line.length > 0)
    .map((line) => JSON.parse(line) as RunEvent);
  const receipt: unknown = JSON.parse(readFileSync(story.receiptPath, "utf8"));
  const expected = expectedFiles(DATA);
  return {
    story,
    events,
    runDir,
    score: scoreRun({ events, receipt, homeDir: world.home, expected }),
  };
}

/** The checks that did not hold, as `phase name`. */
export function brokenChecks(story: StoryResult): string[] {
  return story.phases.flatMap((phase) =>
    Object.entries(phase.checks)
      .filter(([, held]) => !held)
      .map(([name]) => `${phase.id} ${name}`),
  );
}

/** The turns of the good cassette, by what they do. */
export const TURN = {
  answerA: 1,
  firstTests: 2,
  edit: 4,
  testsAfter: 5,
  answerB: 6,
  followUp: 8,
} as const;

export function turnAt(cassette: RawCassette, index: number): RawTurn {
  const turn = cassette.turns[index];
  if (turn === undefined) throw new Error(`the cassette has no turn ${index}`);
  return turn;
}

export function payloads(
  events: readonly RunEvent[],
  type: string,
): Array<Record<string, unknown>> {
  return events
    .filter((event) => event.event_type === type)
    .map((event) => event.payload as Record<string, unknown>);
}
