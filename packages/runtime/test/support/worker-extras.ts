/**
 * What a run has beside its model and its tools in some tests. It has names, because a worker in a program of its own can be told only
 * words.
 */
import type { Message } from "@earendil-works/pi-ai";
import { FlagSet, RUNTIME_FLAGS } from "../../src/flags/registry.ts";
import type { AnswerForm } from "../../src/loop/answer-form.ts";
import type { AnswerWatcher, ContextDoor, StreamPiece, StreamWatch } from "../../src/loop/ports.ts";
import { switchRow } from "./flag-row.ts";
import type { Place, TaskDeps } from "./task.ts";

export const user = (content: string): Message => ({ role: "user", content, timestamp: 1 });

/**
 * stands in: the compaction of `packages/context`, so that these tests know the one place at which the loop asks for it. Before the second
 * request it puts one short message in the place of everything before the last question. The real one is in `packages/cli/test/beside.test.ts`.
 */
export const compact: ContextDoor = async ({ turn, messages }) => {
  if (turn !== 2) return null;
  const [first] = messages;
  return first === undefined ? null : [first, user("Σύνοψη: the note was read.")];
};

/** The words of the program for a question beside the conversation, by which a played model knows it. */
export const ASIDE_WORDS = "Say in one line what was done.";

/** Asks something beside the conversation before the second request, and goes on without waiting for the answer when it is told so. */
export const asksAside =
  (said: string[], waits = true): ContextDoor =>
  async ({ turn, ask, signal }) => {
    if (turn !== 2) return null;
    const asked = ask({ system: ASIDE_WORDS, user: "Διαβάστηκε η σημείωση." }, signal).then(
      (answer) => void said.push(answer),
      (error: { code?: string }) => void said.push(error.code ?? String(error)),
    );
    if (waits) await asked;
    return null;
  };

export const RULE = "Ο κανόνας: πρώτα τρέξε το τεστ.";

/** stands in: a rule that stops at a word, but only until its words are in the conversation. The real rules are in `packages/cli/test/rules.test.ts`. */
export class Watch implements StreamWatch {
  readonly pieces: StreamPiece[] = [];
  readonly word: string;
  begun = 0;

  constructor(word: string) {
    this.word = word;
  }

  begin({ messages }: Parameters<StreamWatch["begin"]>[0]): AnswerWatcher | null {
    this.begun += 1;
    if (JSON.stringify(messages).includes(RULE)) return null;
    let seen = "";
    // stands in: the same rule, for one answer.
    return {
      see: (piece) => {
        this.pieces.push(piece);
        seen += piece.delta;
        return seen.includes(this.word) ? { name: "τεστ-πρώτα", text: RULE } : null;
      },
    };
  }
}

/** Two messages of a person come, one during the read and one during the first change. The same words again are the same message. */
function steered(at: Place): TaskDeps {
  const send = (words: string) => at.messages.steer(at.runId, words, words);
  at.before.set("read", async () => void (await send("πρώτο")));
  at.before.set("write", async ({ values }) => {
    if (values.path === "a.md") await send("δεύτερο");
  });
  return { inbox: at.messages.inboxOf(at.runId) };
}

/** The first of two reads waits until the result of the second one is in the record. */
function reversed(at: Place): TaskDeps {
  const second = Promise.withResolvers<void>();
  at.before.set("read", async ({ callId }) => {
    if (callId === "r1") await second.promise;
  });
  return {
    observe: (written) => {
      if (written.kind !== "event" || written.event.type !== "tool_result") return;
      if (written.event.payload.call_id === "r2") second.resolve();
    },
  };
}

/** The flags of a model that may repair a failed check so often. */
export function repairsOf(value: number): FlagSet {
  const off = { kind: "number", value: 0 } as const;
  const row = { ...switchRow(RUNTIME_FLAGS.check_repair.flag_id, false), default_value: off };
  return new FlagSet("*", [{ ...row, value: { kind: "number", value } }]);
}

/** The last answer has to be a number and nothing else. stands in: the schema of a file, which the command line reads. */
export const aNumber: AnswerForm = {
  problemIn: (answer) => (/^\d+$/.test(answer) ? null : "the answer: is no number"),
};

export const EXTRAS = {
  nothing: () => ({}),
  compact: () => ({ context: compact }),
  asks: () => ({ context: asksAside([]) }),
  watching: () => ({ watch: new Watch("δουλεύουν") }),
  steered,
  reversed,
  number: () => ({ answerForm: aNumber }),
} satisfies Record<string, (at: Place) => TaskDeps>;

export type Extra = keyof typeof EXTRAS;
