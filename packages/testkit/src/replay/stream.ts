/**
 * In-process front end: a function with the StreamFn shape of the Pi agent loop (plan §7.1). It plays a
 * cassette and never throws. A failure becomes an error event and a final message with stopReason
 * "error", as the StreamFn contract asks. Time comes from injected functions, so tests do not wait.
 */
import type {
  Api,
  AssistantMessage,
  AssistantMessageEvent,
  JsonObject,
  Message,
  Model,
  SimpleStreamOptions,
  TranscriptContext,
} from "@earendil-works/pi-ai";
import {
  type AssistantMessageEventStream,
  createAssistantMessageEventStream,
} from "@earendil-works/pi-ai/utils/event-stream";
import { getCurrentTools } from "@earendil-works/pi-ai/utils/transcript";
import { ContractError, parseStrict } from "@harness/protocol";
import { TestkitError } from "../errors.ts";
import type { Cassette, Finish } from "./cassette.ts";
import { message, type NeutralMessage, type ReplayRequest, textOf } from "./neutral.ts";
import { type PlayedTurn, ReplayPlayer } from "./player.ts";
import { argumentText, type Block, blocksOf, type Piece, type ToolBlock } from "./script.ts";
import { NO_COUNTS, normalizeUsage, piUsage } from "./usage.ts";

export interface ReplayStreamOptions {
  now?: () => number;
  sleep?: (ms: number, signal: AbortSignal | undefined) => Promise<void>;
}

export interface ReplayStreamFn {
  (
    model: Model<Api>,
    context: TranscriptContext,
    options?: SimpleStreamOptions,
  ): AssistantMessageEventStream;
  readonly player: ReplayPlayer;
}

/** Waits for ms, or until the signal aborts. Real time is used only when no sleep is injected. */
export function defaultSleep(ms: number, signal: AbortSignal | undefined): Promise<void> {
  return new Promise((resolve) => {
    if (signal?.aborted) {
      resolve();
      return;
    }
    const finish = (): void => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", finish);
      resolve();
    };
    const timer = setTimeout(finish, ms);
    signal?.addEventListener("abort", finish, { once: true });
  });
}

class Aborted extends Error {}
const ABORTED = "ERR_ABORTED: the request was aborted";

function neutralOf(item: Message): NeutralMessage {
  switch (item.role) {
    case "system":
      return message("system", textOf(item.content));
    case "user":
      return message("user", textOf(item.content));
    case "assistant": {
      const text = item.content
        .filter((part) => part.type === "text")
        .map((part) => part.text)
        .join("\n");
      const toolCalls = item.content
        .filter((part) => part.type === "toolCall")
        .map((part) => ({
          id: part.id,
          name: part.name,
          arguments: JSON.stringify(part.arguments),
        }));
      return message("assistant", text, { toolCalls });
    }
    case "toolResult":
      return message("tool", textOf(item.content), {
        toolCallId: item.toolCallId,
        toolName: item.toolName,
      });
  }
}

function requestOf(
  model: Model<Api>,
  context: TranscriptContext,
  options: SimpleStreamOptions | undefined,
): ReplayRequest {
  const recorded: Record<string, unknown> = {};
  if (options?.maxTokens !== undefined) recorded.maxTokens = options.maxTokens;
  if (options?.temperature !== undefined) recorded.temperature = options.temperature;
  if (options?.reasoning !== undefined) recorded.reasoning = options.reasoning;
  return {
    source: "stream",
    model: model.id,
    messages: context.messages.map(neutralOf),
    tools: getCurrentTools(context.messages).map((tool) => ({
      name: tool.name,
      description: tool.description,
      parameters: tool.parameters,
    })),
    options: recorded,
  };
}

function isJsonObject(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Reads tool arguments with the strict reader. A bad text is kept as argumentsError, as Pi does. No
 * text at all is a call without arguments, for Pi's adapters too.
 */
export function readArguments(raw: string): { arguments: JsonObject; argumentsError?: string } {
  if (raw.trim() === "") return { arguments: {} };
  try {
    const value: unknown = parseStrict(raw);
    if (isJsonObject(value)) return { arguments: value };
    return {
      arguments: {},
      argumentsError: "ERR_TOOL_ARGS_NOT_OBJECT: the arguments are not a JSON object",
    };
  } catch (error) {
    const code = error instanceof ContractError ? error.code : "ERR_TOOL_ARGS";
    const text = error instanceof Error ? error.message : "the arguments are not valid";
    return { arguments: {}, argumentsError: `${code}: ${text}` };
  }
}

function providerError(finish: Extract<Finish, { kind: "error" }>): string {
  const code =
    finish.status === 429
      ? "ERR_PROVIDER_RATE_LIMITED"
      : finish.status >= 500
        ? "ERR_PROVIDER_SERVER"
        : "ERR_PROVIDER_HTTP";
  const retry = finish.retryAfterMs === null ? "" : `; retry after ${finish.retryAfterMs} ms`;
  return `${code}: HTTP ${finish.status}: ${finish.message}${retry}`;
}

/** Pi's name for each finish that a complete response can end with. */
function stopReasonOf(kind: "stop" | "tool_use" | "length"): "stop" | "toolUse" | "length" {
  if (kind === "tool_use") return "toolUse";
  return kind;
}

interface Clock {
  now: () => number;
  sleep: (ms: number, signal: AbortSignal | undefined) => Promise<void>;
}

async function pause(ms: number, clock: Clock, signal: AbortSignal | undefined): Promise<void> {
  if (ms > 0) await clock.sleep(ms, signal);
  if (signal?.aborted) throw new Aborted("the request was aborted");
}

/** Plays the blocks of one turn into the stream. Returns the content that the turn produced. */
async function playBlocks(
  out: AssistantMessageEventStream,
  message: AssistantMessage,
  blocks: Block[],
  cut: boolean,
  clock: Clock,
  signal: AbortSignal | undefined,
): Promise<void> {
  for (const [position, block] of blocks.entries()) {
    const lastAndCut = cut && position === blocks.length - 1;
    if (block.kind === "tool") {
      await playTool(out, message, block, lastAndCut, clock, signal);
    } else {
      await playText(out, message, block.kind, block.pieces, lastAndCut, clock, signal);
    }
  }
}

async function playText(
  out: AssistantMessageEventStream,
  message: AssistantMessage,
  kind: "text" | "thinking",
  pieces: Piece[],
  cutInside: boolean,
  clock: Clock,
  signal: AbortSignal | undefined,
): Promise<void> {
  const index = message.content.length;
  const start =
    kind === "text"
      ? { type: "text" as const, text: "" }
      : { type: "thinking" as const, thinking: "" };
  message.content.push(start);
  const readText = (): string => {
    const part = message.content[index];
    return part?.type === "text" ? part.text : part?.type === "thinking" ? part.thinking : "";
  };
  if (kind === "text") out.push({ type: "text_start", contentIndex: index, partial: message });
  else out.push({ type: "thinking_start", contentIndex: index, partial: message });
  for (const piece of pieces) {
    await pause(piece.delayMs, clock, signal);
    const part = message.content[index];
    if (part?.type === "text") part.text += piece.text;
    if (part?.type === "thinking") part.thinking += piece.text;
    if (kind === "text") {
      out.push({ type: "text_delta", contentIndex: index, delta: piece.text, partial: message });
    } else {
      out.push({
        type: "thinking_delta",
        contentIndex: index,
        delta: piece.text,
        partial: message,
      });
    }
  }
  if (cutInside) return;
  if (kind === "text")
    out.push({ type: "text_end", contentIndex: index, content: readText(), partial: message });
  else
    out.push({ type: "thinking_end", contentIndex: index, content: readText(), partial: message });
}

/**
 * A block that the connection cut is never finished: its end event would say that it arrived whole.
 * The blocks before it did.
 */
async function playTool(
  out: AssistantMessageEventStream,
  message: AssistantMessage,
  block: ToolBlock,
  cutInside: boolean,
  clock: Clock,
  signal: AbortSignal | undefined,
): Promise<void> {
  await pause(block.startDelayMs, clock, signal);
  const index = message.content.length;
  const call = {
    type: "toolCall" as const,
    id: block.id,
    name: block.name,
    arguments: {} as JsonObject,
  };
  message.content.push(call);
  out.push({ type: "toolcall_start", contentIndex: index, partial: message });
  for (const piece of block.args) {
    await pause(piece.delayMs, clock, signal);
    out.push({ type: "toolcall_delta", contentIndex: index, delta: piece.text, partial: message });
  }
  if (cutInside) {
    Object.assign(call, { argumentsError: "ERR_PROVIDER_CUT: the tool arguments were cut" });
    return;
  }
  const read = readArguments(argumentText(block));
  call.arguments = read.arguments;
  if (read.argumentsError !== undefined)
    Object.assign(call, { argumentsError: read.argumentsError });
  out.push({ type: "toolcall_end", contentIndex: index, toolCall: call, partial: message });
}

/** Marks the tool calls that the connection cut short, so no caller takes them for complete. */
function markCut(message: AssistantMessage, reason: string): void {
  for (const part of message.content) {
    if (part.type === "toolCall" && !("argumentsError" in part)) {
      Object.assign(part, { argumentsError: reason });
    }
  }
}

function failure(
  model: Model<Api>,
  started: number,
  reason: "error" | "aborted",
  text: string,
): AssistantMessageEvent {
  const error: AssistantMessage = {
    role: "assistant",
    content: [],
    api: model.api,
    provider: model.provider,
    model: model.id,
    usage: piUsage(NO_COUNTS),
    stopReason: reason,
    errorMessage: text,
    timestamp: started,
  };
  return { type: "error", reason, error };
}

async function play(
  out: AssistantMessageEventStream,
  player: ReplayPlayer,
  request: ReplayRequest,
  model: Model<Api>,
  clock: Clock,
  signal: AbortSignal | undefined,
): Promise<void> {
  const started = clock.now();
  if (signal?.aborted) {
    // Nothing was sent, so no turn is used and no request is recorded.
    out.push(failure(model, started, "aborted", ABORTED));
    return;
  }
  let played: PlayedTurn;
  try {
    played = player.next(request);
  } catch (error) {
    const code = error instanceof TestkitError ? error.code : "ERR_REPLAY";
    out.push(
      failure(
        model,
        started,
        "error",
        `${code}: ${error instanceof Error ? error.message : "replay failed"}`,
      ),
    );
    return;
  }
  const turn = played.turn;
  const finish = turn.finish;
  if (finish.kind === "error") {
    out.push(failure(model, started, "error", providerError(finish)));
    return;
  }
  const message: AssistantMessage = {
    role: "assistant",
    content: [],
    api: model.api,
    provider: model.provider,
    model: model.id,
    responseId: `replay-${played.requestNumber}`,
    // The counts come at the end of an answer. An answer that breaks off has none.
    usage: piUsage(NO_COUNTS),
    stopReason: "stop",
    timestamp: started,
  };
  out.push({ type: "start", partial: message });
  try {
    await playBlocks(out, message, blocksOf(turn), finish.kind === "cut", clock, signal);
    if (finish.kind === "cut") {
      // "terminated" is the word of Node for a dropped connection. Pi reads it as worth a retry.
      const text =
        "ERR_PROVIDER_CUT: terminated: the connection ended before the response was complete";
      markCut(message, text);
      message.stopReason = "error";
      message.errorMessage = text;
      out.push({ type: "error", reason: "error", error: message });
      return;
    }
    const reason = stopReasonOf(finish.kind);
    message.stopReason = reason;
    if (turn.usage !== null) message.usage = piUsage(normalizeUsage(turn.usage));
    out.push({ type: "done", reason, message });
  } catch (error) {
    if (!(error instanceof Aborted)) throw error;
    markCut(message, ABORTED);
    message.stopReason = "aborted";
    message.errorMessage = ABORTED;
    out.push({ type: "error", reason: "aborted", error: message });
  }
}

/** The stream function of a cassette. Every call takes the next scripted turn. */
export function createReplayStream(
  cassette: Cassette,
  options: ReplayStreamOptions = {},
): ReplayStreamFn {
  const player = new ReplayPlayer(cassette);
  const clock: Clock = {
    now: options.now ?? Date.now,
    sleep: options.sleep ?? defaultSleep,
  };
  const stream = (
    model: Model<Api>,
    context: TranscriptContext,
    requestOptions?: SimpleStreamOptions,
  ): AssistantMessageEventStream => {
    const out = createAssistantMessageEventStream();
    const request = requestOf(model, context, requestOptions);
    play(out, player, request, model, clock, requestOptions?.signal).catch((error: unknown) => {
      out.push(failure(model, clock.now(), "error", `ERR_REPLAY_INTERNAL: ${String(error)}`));
    });
    return out;
  };
  return Object.assign(stream, { player }) as ReplayStreamFn;
}
