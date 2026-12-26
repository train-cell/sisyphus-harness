/**
 * Whether a server speaks the form as this program needs it (plan H8: "Support … by conformance", §16.4). A few small requests show it: an
 * answer in pieces with an end, the counts, the limit of an answer, Greek letters, a call and its result, a stop, and a name that no model
 * has. It says nothing about how good a model is: that is what the exam of `bench model` measures.
 */
import type { AssistantMessage, Message, Tool } from "@earendil-works/pi-ai";
import { normalizeContext } from "@earendil-works/pi-ai/utils/transcript";
import { lineOf } from "../checks/answer.ts";
import { messageOf } from "../errors.ts";
import { readAnswer } from "../loop/model-call.ts";
import type { ModelAttempt, ModelInfo, ProviderAdapter } from "./types.ts";

export const CONFORMANCE_CHECKS = [
  "list",
  "pieces",
  "counts",
  "limit",
  "letters",
  "call",
  "result",
  "stop",
  "stranger",
] as const;

export interface ConformanceFinding {
  readonly check: (typeof CONFORMANCE_CHECKS)[number];
  /** `fault`: work with this server goes wrong. `note`: it works, and something is less good or could not be seen. */
  readonly outcome: "good" | "fault" | "note";
  readonly detail: string;
}

/** A model may first have to be loaded, and a small computer reads slowly. */
const PATIENCE_MS = 300_000;
const ANSWER_TOKENS = 2_048;
const SHORT_TOKENS = 16;
/** Some servers count the sign that ends an answer too. */
const COUNTED_BESIDE = 4;
/** No token of a language that these requests ask for stands for more letters than this. */
const LETTERS_OF_A_TOKEN = 24;
const GREEK = "Καλημέρα, κόσμε! Πώς είσαι;";
const NOTE: Tool = {
  name: "save_note",
  description: "Keeps one note",
  parameters: {
    type: "object",
    properties: { text: { type: "string" } },
    required: ["text"],
    additionalProperties: false,
  } as Tool["parameters"],
};
const TOOLS = new Map([[NOTE.name, NOTE]]);

interface Said {
  readonly attempt: ModelAttempt;
  readonly message: AssistantMessage;
  readonly text: string;
  readonly pieces: number;
  /** Null when an answer came to its own end. */
  readonly failure: string | null;
}

type Finding = Omit<ConformanceFinding, "check">;
const good = (detail: string): Finding => ({ outcome: "good", detail });
const fault = (detail: string): Finding => ({ outcome: "fault", detail });
const note = (detail: string): Finding => ({ outcome: "note", detail });

/** Asks one thing after the other and says at once what it has seen. It ends early when the server answers nothing at all. */
export async function* conformanceOf(
  adapter: ProviderAdapter,
  model: ModelInfo,
  signal: AbortSignal,
): AsyncGenerator<ConformanceFinding, void> {
  const asker = new Asker(adapter, model, signal);
  const list = await listed(adapter, model, signal);
  yield { check: "list", ...list };
  if (list.outcome === "fault") return;

  const counting = await asker.ask("Write the numbers from 1 to 30, each on a line of its own.");
  yield { check: "pieces", ...piecesOf(counting) };
  if (counting.failure !== null) return;
  yield { check: "counts", ...countsOf(counting) };
  yield { check: "limit", ...limitOf(await asker.ask(LONG, { most: SHORT_TOKENS })) };
  yield { check: "letters", ...lettersOf(await asker.ask(`Repeat exactly this: ${GREEK}`)) };

  const question = said('Call the tool save_note once, with the text "γάλα και ψωμί".');
  const calling = await asker.ask([question], { tools: [NOTE] });
  const { message, checked } = readAnswer(calling.message, calling.attempt, TOOLS, 1);
  const call = callOf(calling, checked);
  yield { check: "call", ...call };
  if (call.outcome === "good") {
    const results = checked.calls.map(({ name }, at) => resultOf(message, name, at));
    const answer = await asker.ask([question, message, ...results], { tools: [NOTE] });
    yield {
      check: "result",
      ...(answer.failure === null
        ? good("it takes the result of a tool, and goes on")
        : fault(`it does not take the result of a tool: ${answer.failure}`)),
    };
  }
  yield { check: "stop", ...(await stopped(asker)) };
  yield { check: "stranger", ...(await stranger(asker, model)) };
}

const LONG = "Write the numbers from 1 to 300 as words, one after the other, and nothing else.";

const said = (content: string): Message => ({ role: "user", content, timestamp: 1 });

const resultOf = (answer: AssistantMessage, toolName: string, at: number): Message => {
  const ids = answer.content.flatMap((part) => (part.type === "toolCall" ? [part.id] : []));
  return {
    role: "toolResult",
    toolCallId: ids[at] ?? "",
    toolName,
    content: [{ type: "text", text: "saved" }],
    isError: false,
    timestamp: 1,
  };
};

interface Asked {
  readonly most?: number;
  readonly tools?: Tool[];
  readonly modelId?: string;
  /** Asked after each piece: whether somebody stops the answer now. */
  readonly stopsAt?: (pieces: number) => boolean;
}

class Asker {
  readonly #adapter: ProviderAdapter;
  readonly #model: ModelInfo;
  readonly #signal: AbortSignal;

  constructor(adapter: ProviderAdapter, model: ModelInfo, signal: AbortSignal) {
    this.#adapter = adapter;
    this.#model = model;
    this.#signal = signal;
  }

  async ask(question: string | Message[], asked: Asked = {}): Promise<Said> {
    const { most = ANSWER_TOKENS, tools, modelId, stopsAt } = asked;
    const model = { ...this.#model, id: modelId ?? this.#model.id };
    const maxOutputTokens = Math.min(most, model.maxOutputTokens);
    const stop = new AbortController();
    const signal = AbortSignal.any([this.#signal, AbortSignal.timeout(PATIENCE_MS), stop.signal]);
    const attempt = this.#adapter.stream({
      model,
      context: normalizeContext({
        systemPrompt: "You follow the instruction and add nothing to it.",
        messages: typeof question === "string" ? [said(question)] : question,
        ...(tools === undefined ? {} : { tools }),
      }),
      signal,
      maxOutputTokens,
      cache: false,
      // Nothing is paid here: whoever asks this way has made sure that the server is on this computer and free.
      admit: async () => ({ chargeId: "conformance", maxOutputTokens }),
    });
    let pieces = 0;
    for await (const event of attempt.events) {
      if (event.type !== "text_delta" && event.type !== "thinking_delta") continue;
      pieces += 1;
      if (stopsAt?.(pieces) === true) stop.abort();
    }
    this.#signal.throwIfAborted();
    const message = await attempt.events.result();
    const text = message.content.flatMap((part) => (part.type === "text" ? [part.text] : []));
    return { attempt, message, text: text.join(""), pieces, failure: failureOf(attempt, message) };
  }
}

function failureOf(attempt: ModelAttempt, message: AssistantMessage): string | null {
  const wire = attempt.wire();
  if (wire.tooLarge) return "the answer is larger than any answer may be";
  if (message.stopReason === "error" || message.stopReason === "aborted") {
    const status = attempt.http()?.status;
    const why = (message.errorMessage ?? "it broke off").slice(0, 400);
    return status === undefined || status < 400 || why.includes(String(status))
      ? why
      : `${status} ${why}`;
  }
  return wire.ended ? null : `the answer has no end (${attempt.wire().finish ?? "no reason"})`;
}

async function listed(
  adapter: ProviderAdapter,
  { id }: ModelInfo,
  signal: AbortSignal,
): Promise<Finding> {
  let names: readonly string[];
  try {
    names = await adapter.listModels(
      AbortSignal.any([signal, AbortSignal.timeout(PATIENCE_MS)]),
      "conformance",
    );
  } catch (error) {
    signal.throwIfAborted();
    return note(`it gives no list of its models: ${messageOf(error)}`);
  }
  // Ollama leaves the mark out that stands for "the newest one".
  return names.some((name) => name === id || name === `${id}:latest`)
    ? good(`it has ${id}`)
    : fault(`it does not have ${id} now`);
}

function piecesOf({ failure, attempt, pieces, text }: Said): Finding {
  if (failure !== null) return fault(`it gives no whole answer: ${failure}`);
  if (text.trim() === "")
    return attempt.wire().cutByLength
      ? note("the model thought until its answer was at the limit, and said nothing")
      : fault("it answers without a word");
  return pieces > 1
    ? good(`an answer comes in pieces (${pieces}) and has an end`)
    : note("an answer comes all at once, so nothing is seen while the model writes");
}

function countsOf({ attempt }: Said): Finding {
  const { usage } = attempt.wire();
  if (usage === null || usage.inputTotal === null || usage.output === null)
    return note("it does not say how many tokens it has read and written, so they are estimated");
  return usage.inputTotal > 0 && usage.output > 0
    ? good("it says how many tokens it has read and written")
    : fault("it counts 0 tokens for an answer with words, so no limit of tokens would hold");
}

function limitOf({ failure, attempt, text }: Said): Finding {
  if (failure !== null) return fault(`it takes no limit for an answer: ${failure}`);
  const { usage, cutByLength } = attempt.wire();
  const written = usage?.output ?? null;
  const isLonger =
    written === null
      ? text.length > SHORT_TOKENS * LETTERS_OF_A_TOKEN
      : written > SHORT_TOKENS + COUNTED_BESIDE;
  if (isLonger)
    return fault(
      `an answer may have ${SHORT_TOKENS} tokens, and it has ${written ?? "far more"}: the limit is not kept`,
    );
  if (cutByLength) return good("it keeps the limit of an answer, and says that it has cut it");
  return written !== null && written < SHORT_TOKENS
    ? note("the model ended by itself before the limit, so nothing was seen of it")
    : fault("it cuts an answer and does not say so: half an answer would count as a whole one");
}

function lettersOf({ failure, text }: Said): Finding {
  if (failure !== null) return fault(`it does not take Greek: ${failure}`);
  if (text.includes("\ufffd")) return fault("letters are broken where two pieces meet");
  return text.includes("Καλημέρα")
    ? good("Greek letters come whole")
    : note("the model did not repeat the Greek words, so nothing was seen of its letters");
}

function callOf(
  { failure, text }: Said,
  checked: ReturnType<typeof readAnswer>["checked"],
): Finding {
  if (failure !== null) return fault(`it takes no tools, and no work goes without: ${failure}`);
  if (checked.calls.length === 0)
    return text.includes(NOTE.name)
      ? fault("a call comes as text: the server does not read the calls of this model")
      : note("the model called no tool, so nothing was seen of its calls");
  if (checked.defect !== null) return fault(lineOf(checked.defect));
  return good("a call comes whole, with its own ID and its arguments");
}

async function stopped(asker: Asker): Promise<Finding> {
  const cut = await asker.ask(LONG, { stopsAt: (pieces) => pieces === 2 });
  if (cut.message.stopReason !== "aborted")
    return note("the answer was over before it could be stopped");
  const next = await asker.ask("Answer with one word: yes.");
  return next.failure === null
    ? good("an answer can be stopped, and the next one comes")
    : fault(`after a stop it does not answer any more: ${next.failure}`);
}

async function stranger(asker: Asker, { id }: ModelInfo): Promise<Finding> {
  const { failure } = await asker.ask("Answer with one word: yes.", { modelId: `no-${id}-here` });
  return failure === null
    ? note("it answers under every name, so nobody notices when the name of the model is wrong")
    : good("it refuses a name that no model has");
}
