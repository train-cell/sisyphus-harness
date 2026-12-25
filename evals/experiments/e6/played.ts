/**
 * The played models of the pilot (plan §11.6 E6). Such a model heeds some words. What it does shows only when its request has come: with one of
 * these words anywhere in the request it works in one way, and without them in another. So a difference between two versions of a part comes
 * from what the harness has sent, and never from the name of an arm. The numbers say nothing about any real model.
 */
import { createHash } from "node:crypto";
import { type Cassette, parseCassette } from "../../../packages/testkit/src/index.ts";
import { ExperimentError } from "../lib/errors.ts";
import { type ModelServer, startModelServer } from "../lib/model-server.ts";
import { setUp } from "../lib/models.ts";
import { type PlayedModel, readModels } from "../lib/settings.ts";

/** Calls of tools, one answer after the other, and then the last words. */
export interface Way {
  readonly steps: readonly (readonly Call[])[];
  readonly text: string;
}

export type Call = readonly [tool: string, args: { readonly [name: string]: unknown }];

export interface Player {
  readonly id: string;
  /** Words of a change that this model does as it is told. */
  readonly heeds: readonly string[];
  readonly told: Way;
  readonly untold: Way;
  /** A smaller window than usual, so that a conversation has to be shortened soon. */
  readonly window?: Pick<PlayedModel, "context_window" | "max_output_tokens">;
}

/** Its window and its made-up prices are those of this played model of the experiments. */
const LIKE = "small";
/** When a check has failed the harness asks once more. The model has nothing better to say then. */
const AGAIN = 4;

/** A whole comparison sets something aside for about two thousand attempts. The prices are made up, as the money is. */
const ALLOWED_USD = 1_000;

/** The model behind its address, and written down in `home` as its owner would do it. */
export async function play(player: Player, home: string): Promise<ModelServer> {
  const { id, heeds } = player;
  const like = readModels().get(LIKE);
  if (like === undefined) throw new ExperimentError("ERR_SETTINGS_INVALID", `no model ${LIKE}`);
  const about = { ...like, ...player.window };
  const server = await startModelServer({
    ...{ model: id, contextWindow: about.context_window, heeds },
    cassette: recordingOf(player),
  });
  setUp(
    { path: home },
    { models: new Map([[id, about]]), defaultModel: id, routing: [] },
    new Map([[id, server]]),
    ALLOWED_USD,
  );
  return server;
}

function recordingOf({ id, heeds, told, untold }: Player): Cassette {
  // Whoever heeds nothing works in one way.
  const turns =
    heeds.length === 0
      ? turnsOf(untold, "[alone]")
      : [...turnsOf(told, "[told]"), ...turnsOf(untold, "[untold]")];
  return parseCassette({
    ...{ cassette_version: 1, name: `played-${id}`, model: { id, provider: "played" } },
    turns,
  });
}

function turnsOf({ steps, text }: Way, mark: string): object[] {
  const when = (index: number) => ({ turn: index + 1, contains: mark });
  const words = [{ type: "text", text: text === "" ? "Έτοιμο. Done." : text }];
  return [
    ...steps.map((calls, index) => ({
      when: when(index),
      chunks: calls.flatMap(([name, args], at) => [
        { type: "tool_call", id: `c${at + 1}`, name },
        { type: "tool_args", text: JSON.stringify(args) },
      ]),
      finish: "tool_use",
    })),
    ...Array.from({ length: AGAIN }, (_, more) => ({
      ...{ when: when(steps.length + more), chunks: words, finish: "stop" },
    })),
  ];
}

export const digestOf = (bytes: string | Buffer): string =>
  createHash("sha256").update(bytes).digest("hex");

/** The task of an attempt or of a person comes as JSON on the standard input. */
export async function asked<T>(): Promise<T> {
  const pieces: Buffer[] = [];
  for await (const piece of process.stdin) pieces.push(piece as Buffer);
  return JSON.parse(Buffer.concat(pieces).toString("utf8")) as T;
}

/** What the program does until it ends, and then the end of everything that was opened, the last one first. */
export async function toItsEnd(
  what: string,
  work: (opened: (() => Promise<unknown>)[], signal: AbortSignal) => Promise<void>,
): Promise<void> {
  const interrupt = new AbortController();
  for (const signal of ["SIGTERM", "SIGINT"] as const) process.on(signal, () => interrupt.abort());
  const opened: (() => Promise<unknown>)[] = [];
  try {
    await work(opened, interrupt.signal);
  } catch (error) {
    const { code = "ERR_ARM", message } = error as { code?: string; message: string };
    process.stderr.write(`${what}: ${code}: ${message}\n`);
    process.exitCode = interrupt.signal.aborted ? 143 : 1;
  } finally {
    for (const end of opened.reverse()) await end();
  }
}
