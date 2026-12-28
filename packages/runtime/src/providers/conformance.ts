/**
 * Whether a server speaks the form as this program needs it (plan H8: "Support … by conformance", §16.4). A few small requests show it: an
 * answer in pieces with an end, the counts, the limit of an answer, Greek letters, a call and its result, a stop, and a name that no model
 * has. It says nothing about how good a model is: that is what the exam of `bench model` measures.
 */
import type { AssistantMessage, Message, Tool } from "@earendil-works/pi-ai";
import { normalizeContext } from "@earendil-works/pi-ai/utils/transcript";
import { lineOf } from "../checks/answer.ts";
import { messageOf } from "../errors.ts";
import { DEFAULT_PATIENCE, type Patience, readAnswer, waitAfter } from "../loop/model-call.ts";
import { effortFor } from "./effort.ts";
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
  /** At `list`: how many tokens the model reads at once, when the list says it. */
  readonly contextWindow?: number;
}

const LIST_MS = 300_000;
const ANSWER_TOKENS = 2_048;
const SHORT_TOKENS = 16;
/** Some servers count the sign that ends an answer too. */
const COUNTED_BESIDE = 4;
/** No token of what these requests ask for stands for more letters than this. */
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
/** An argument with the name `text` in one of the ways in which models write a call: `"text":`, `(text=`, `=text>`, `>text<`. */
const WRITTEN_ARGUMENT = /["'=>(]text["'=<>]/;
/** What some servers leave in the answer: what the model has thought about it. */
const THOUGHT = /<think>[\s\S]*?(?:<\/think>|$)/g;
/** The sign for a broken letter, or what an old server writes in the place of letters that it does not know. */
const BROKEN_LETTERS = /\ufffd|\?{3}/;

interface Said {
  readonly attempt: ModelAttempt;
  readonly message: AssistantMessage;
  readonly text: string;
  readonly pieces: number;
  /** Null when an answer came to its own end. */
  readonly failure: string | null;
  /** It ended because `stopsAt` said so, and for no other reason. */
  readonly isStopped: boolean;
}

type Finding = Omit<ConformanceFinding, "check">;
const good = (detail: string): Finding => ({ outcome: "good", detail });
const fault = (detail: string): Finding => ({ outcome: "fault", detail });
const note = (detail: string): Finding => ({ outcome: "note", detail });

/**
 * Asks one thing after the other and says at once what it has seen. It ends early when the server answers nothing at all. A server may be
 * as slow and as silent as in a run: a model may first have to be loaded, and a small computer reads slowly.
 */
export async function* conformanceOf(
  adapter: ProviderAdapter,
  model: ModelInfo,
  signal: AbortSignal,
  patience: Patience = DEFAULT_PATIENCE,
): AsyncGenerator<ConformanceFinding, void> {
  const asker = new Asker(adapter, model, signal, patience);
  const list = await listed(adapter, model, signal);
  if (list !== null) yield { check: "list", ...list };
  const counting = await asker.ask("Write the numbers from 1 to 30, each on a line of its own.");
  // A list can have another name for the same model: the path of a file, or a name that the server was started with.
  if (list === null) {
    yield { check: "list", ...unlisted(counting, model) };
    if (counting.failure !== null) return;
  }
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
  readonly #patience: Patience;

  constructor(adapter: ProviderAdapter, model: ModelInfo, signal: AbortSignal, patience: Patience) {
    this.#adapter = adapter;
    this.#model = model;
    this.#signal = signal;
    this.#patience = patience;
  }

  async ask(question: string | Message[], asked: Asked = {}): Promise<Said> {
    const { most = ANSWER_TOKENS, tools, modelId, stopsAt } = asked;
    const model = { ...this.#model, id: modelId ?? this.#model.id };
    const maxOutputTokens = Math.min(most, model.maxOutputTokens);
    const least = effortFor(model.efforts, "low");
    const stop = new AbortController();
    const quiet = new AbortController();
    const signal = AbortSignal.any([this.#signal, quiet.signal, stop.signal]);
    const attempt = this.#adapter.stream({
      model,
      context: normalizeContext({
        systemPrompt: "You follow the instruction and add nothing to it.",
        messages: typeof question === "string" ? [said(question)] : question,
        ...(tools === undefined ? {} : { tools }),
      }),
      signal,
      maxOutputTokens,
      // A model that takes a word about it is asked as a run would ask it, with the least.
      ...(least === undefined ? {} : { effort: least }),
      cache: false,
      // Nothing is paid here: whoever asks this way has made sure that the server is on this computer and free.
      admit: async () => ({ chargeId: "conformance", maxOutputTokens }),
    });
    let waited = this.#patience.firstEventMs;
    const wait = () => setTimeout(() => quiet.abort(), waited);
    let timer = wait();
    let pieces = 0;
    try {
      for await (const event of attempt.events) {
        clearTimeout(timer);
        waited = waitAfter(event, this.#adapter.dialects, this.#patience);
        timer = wait();
        if (event.type !== "text_delta" && event.type !== "thinking_delta") continue;
        pieces += 1;
        if (stopsAt?.(pieces) === true) stop.abort();
      }
    } finally {
      clearTimeout(timer);
    }
    this.#signal.throwIfAborted();
    const message = await attempt.events.result();
    const text = message.content.flatMap((part) => (part.type === "text" ? [part.text] : []));
    const isAborted = message.stopReason === "aborted";
    return {
      ...{ attempt, message, text: text.join(""), pieces },
      failure:
        isAborted && quiet.signal.aborted
          ? `it said nothing for ${Math.ceil(waited / 1_000)} seconds, and a run waits no longer`
          : failureOf(attempt, message, this.#adapter.dialects),
      isStopped: isAborted && stop.signal.aborted,
    };
  }
}

/** What a server that knows only the chat form answers to `/responses`: the address is not there. */
const NO_SUCH_ADDRESS = [404, 405, 501];

function failureOf(
  attempt: ModelAttempt,
  message: AssistantMessage,
  dialects: readonly string[],
): string | null {
  const wire = attempt.wire();
  if (wire.tooLarge) return "the answer is larger than any answer may be";
  if (message.stopReason === "error" || message.stopReason === "aborted") {
    const status = attempt.http()?.status;
    const why = (message.errorMessage ?? "it broke off").slice(0, 400);
    const said =
      status === undefined || status < 400 || why.includes(String(status))
        ? why
        : `${status} ${why}`;
    // The way out is the other form of the same server, which the person sets up with a flag of the command line.
    return dialects.includes("openai-responses") && NO_SUCH_ADDRESS.includes(status ?? 0)
      ? `${said}. This server has no /responses, so it speaks only the form of chat completions: set it up with --form openai`
      : said;
  }
  return wire.ended ? null : `the answer has no end (${attempt.wire().finish ?? "no reason"})`;
}

/** Null when the list has another name for every model. */
async function listed(
  adapter: ProviderAdapter,
  { id }: ModelInfo,
  signal: AbortSignal,
): Promise<Finding | null> {
  // Ollama leaves the mark out that stands for "the newest one".
  const isIt = (name: string) => name === id || name === `${id}:latest`;
  let names: readonly string[];
  let contextWindow: number | null = null;
  try {
    names = await adapter.listModels(
      AbortSignal.any([signal, AbortSignal.timeout(LIST_MS)]),
      "conformance",
      (name, window) => {
        if (isIt(name)) contextWindow = window;
      },
    );
  } catch (error) {
    signal.throwIfAborted();
    return note(`it gives no list of its models: ${messageOf(error)}`);
  }
  if (!names.some(isIt)) return null;
  const found = good(`it has ${id}`);
  return contextWindow === null ? found : { ...found, contextWindow };
}

const unlisted = ({ failure }: Said, { id }: ModelInfo): Finding =>
  failure === null
    ? note(`it does not name ${id}, and answers under that name: perhaps with another model`)
    : fault(`it does not have ${id} now: ${failure}`);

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

function countsOf({ attempt, text }: Said): Finding {
  const { usage } = attempt.wire();
  if (usage === null || usage.inputTotal === null || usage.output === null)
    return note("it does not say how many tokens it has read and written, so they are estimated");
  const isFewer = usage.output * LETTERS_OF_A_TOKEN < text.length;
  if (usage.inputTotal === 0 || usage.output === 0 || isFewer)
    return fault(
      `it counts ${usage.inputTotal} tokens read and ${usage.output} written for an answer of ${text.length} letters, so no limit of tokens would hold`,
    );
  return good("it says how many tokens it has read and written");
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
  if (written === null)
    return note(
      "it says neither that it has cut the answer nor how long it was: perhaps it was whole",
    );
  return written < SHORT_TOKENS
    ? note("the model ended by itself before the limit, so nothing was seen of it")
    : fault("it cuts an answer and does not say so: half an answer would count as a whole one");
}

function lettersOf({ failure, text }: Said): Finding {
  if (failure !== null) return fault(`it does not take Greek: ${failure}`);
  if (BROKEN_LETTERS.test(text)) return fault("Greek letters come broken");
  return text.includes("Καλημέρα")
    ? good("Greek letters come whole")
    : note("the model did not repeat the Greek words, so nothing was seen of its letters");
}

function callOf(
  { failure, text, attempt }: Said,
  checked: ReturnType<typeof readAnswer>["checked"],
): Finding {
  if (failure !== null) return fault(`it takes no tools, and no work goes without: ${failure}`);
  if (checked.calls.length === 0) {
    const answer = text.replace(THOUGHT, "");
    if (answer.includes(NOTE.name) && WRITTEN_ARGUMENT.test(answer))
      return fault("a call comes as text: the server does not read the calls of this model");
    // It has said that a call comes, and none has come.
    if (checked.defect?.code === "ERR_CALL_CUT") return fault(lineOf(checked.defect));
    return attempt.wire().cutByLength
      ? note("the model thought until its answer was at the limit, and called no tool")
      : note("the model called no tool, so nothing was seen of its calls");
  }
  if (checked.defect !== null) return fault(lineOf(checked.defect));
  if (checked.calls.some(({ values }) => BROKEN_LETTERS.test(String(values.text))))
    return fault("Greek letters in a call come broken");
  return good("a call comes whole, with its own ID and its arguments");
}

const SHORT = { most: SHORT_TOKENS };

async function stopped(asker: Asker): Promise<Finding> {
  const cut = await asker.ask(LONG, { stopsAt: (pieces) => pieces === 2 });
  if (!cut.isStopped)
    return cut.failure === null
      ? note("the answer was over before it could be stopped")
      : fault(`a long answer breaks off: ${cut.failure}`);
  const next = await asker.ask("Answer with one word: yes.", SHORT);
  return next.failure === null
    ? good("an answer can be stopped, and the next one comes")
    : fault(`after a stop it does not answer any more: ${next.failure}`);
}

async function stranger(asker: Asker, { id }: ModelInfo): Promise<Finding> {
  const { failure, attempt } = await asker.ask("Answer with one word: yes.", {
    ...SHORT,
    modelId: `no-${id}-here`,
  });
  if (failure === null)
    return note(
      "it answers under every name, so nobody notices when the name of the model is wrong",
    );
  if (attempt.refused()?.code === "ERR_DENIED")
    return note(
      "the kernel sends only the names that you have set up, so nobody knows what this server does with a wrong one",
    );
  const status = attempt.http()?.status ?? 0;
  return status >= 400 && status < 500
    ? good("it refuses a name that no model has")
    : note(`it breaks at a name that no model has: ${failure}`);
}
