/**
 * The writer of the streams (plan Appendix B "Redaction"): the messages of a run as a reader may see them. The words of a model come in
 * pieces, an event for each, and a secret can be cut between two of them. So the pieces are one text for the redactor of the kernel. The end
 * of a piece that could begin a secret waits for the next one. The reader still gets every event once and in its order: an event waits as a
 * whole, and what was held at its end comes with the event after it.
 */
import { type Cleaner, gather, type Piece, rebuilt } from "../clean.ts";
import type { Session } from "../sessions.ts";
import type { RunEvent, StreamMessage } from "../wire.ts";
import {
  eventsBefore,
  type FollowRequest,
  follow,
  isGone,
  MOST_LOSSES,
  pause,
  pauseAfter,
} from "./follow.ts";
import { within } from "./sse.ts";

/** An event whose end is held does not wait longer. What it shows then is at most what the end of a text would show. */
const WAIT_MS = 400;
/** So many messages at once go to the kernel, when they are there. */
const MOST_AT_ONCE = 200;
/** Whoever comes back in the middle of a text has a beginning that this stream never saw. It is looked for in so many events before. */
const LOOK_BACK = 1_000;
/** The longest secret with an escape of six for each letter, and some more. Pieces farther back cannot belong to the same one. */
const MOST_CONTEXT = 512 << 10;

const NO_NAMES: ReadonlySet<string> = new Set();

interface CleanRequest {
  readonly cleaner: Cleaner;
  /** The events up to this one, at most `LOOK_BACK` of them. */
  readonly before: (cursor: number) => Promise<readonly RunEvent[]>;
  /** The last event that the reader has. */
  readonly after: number;
  readonly signal: AbortSignal;
  readonly pauseMs?: (losses: number) => number;
}

type Messages = AsyncGenerator<StreamMessage, void, undefined>;

async function* cleaned(messages: Messages, request: CleanRequest): Messages {
  const { cleaner, before, after, signal, pauseMs = pauseAfter } = request;
  /** The pieces that the next ones still depend on. The reader has them. */
  let context: readonly Piece[] = [];
  /** An event that waits, because its end could begin a secret. */
  let waiting: StreamMessage | null = null;

  /** The kernel can be away for a moment, as for the events themselves. */
  const there = async <T>(ask: () => Promise<T>): Promise<T> => {
    for (let losses = 1; ; losses += 1)
      try {
        return await ask();
      } catch (error) {
        if (signal.aborted || !isGone(error) || losses > MOST_LOSSES) throw error;
        await pause(pauseMs(losses), signal);
      }
  };
  const goOnAfter = async (cursor: number): Promise<void> => {
    context = cursor === 0 ? [] : piecesOf(await there(() => before(cursor)));
  };
  /** `isAll`: nothing follows now, so no event waits. */
  const seen = async (some: readonly StreamMessage[], isAll: boolean): Promise<StreamMessage[]> => {
    const texts = new Set<string>();
    const pieces: Piece[] = [];
    for (const [at, message] of some.entries()) {
      gather(withoutPiece(message), NO_NAMES, texts);
      const text = pieceOf(message);
      const next = some[at + 1];
      const isAwaited = next === undefined ? isAll : pieceOf(next) === null;
      if (text !== null) pieces.push({ text, is_awaited: isAwaited });
    }
    const all = [...context, ...pieces];
    const shown = await there(() => cleaner.ask(texts, all));
    const own = shown.pieces.slice(context.length);
    const last = some.at(-1);
    waiting = null;
    if (!isAll && last !== undefined && pieceOf(last) !== null && own.at(-1)?.is_holding === true) {
      waiting = last;
      all.pop();
    }
    if (pieces.length > 0) context = nearEnd(all.slice(shown.settled));
    let at = 0;
    return some.slice(0, waiting === null ? undefined : -1).map((message) => {
      const clean = rebuilt(message, NO_NAMES, shown.changed) as StreamMessage;
      if (pieceOf(message) === null) return clean;
      const text = own[at]?.text ?? "";
      at += 1;
      return withPiece(clean, text);
    });
  };

  await goOnAfter(after);
  const source = groupsOf(messages);
  let next = source.next();
  try {
    for (;;) {
      const step = waiting === null ? await next : await within(next, WAIT_MS);
      if (step === null || step.done === true) {
        if (waiting !== null) yield* await seen([waiting], true);
        if (step !== null) return;
        continue;
      }
      next = source.next();
      // intentionally ignored: the same promise is waited for in the next round, and its failure is thrown there
      next.catch(() => undefined);
      // A reset is another beginning: what the reader has of the text ends there.
      let from = 0;
      const group = waiting === null ? step.value : [waiting, ...step.value];
      for (const [at, message] of group.entries()) {
        if (message.type !== "reset") continue;
        yield* await seen(group.slice(from, at + 1), true);
        await goOnAfter(message.cursor);
        from = at + 1;
      }
      if (from < group.length) yield* await seen(group.slice(from), false);
    }
  } catch (error) {
    if (signal.aborted) return;
    yield { type: "failure", error: await failureOf(cleaner, error) };
  } finally {
    // intentionally ignored: nobody reads on, and the signal of the caller ends what still runs
    source.return().catch(() => undefined);
  }
}

/** A run as a reader may see it: the events after the last one that they have, and what comes. */
export function followClean(request: FollowRequest, cleaner: Cleaner): Messages {
  const { line, runId, after, signal, pauseMs } = request;
  return cleaned(follow(request), {
    ...{ cleaner, after, signal },
    before: (cursor) => eventsBefore(line, runId, cursor, LOOK_BACK),
    ...(pauseMs === undefined ? {} : { pauseMs }),
  });
}

/**
 * What a paired phone hears of a question in the events of a run: that there is one. What it asks, and the code that answers it, a phone gets
 * only from the list of questions, which knows what this phone may see.
 */
async function* withoutQuestions(messages: Messages): Messages {
  for await (const message of messages) {
    if (message.type !== "event" || message.event.event_type !== "approval_needed") yield message;
    else {
      const { approval_id } = message.event.payload as { readonly approval_id?: unknown };
      const payload = approval_id === undefined ? {} : { approval_id };
      yield { ...message, event: { ...message.event, payload } };
    }
  }
}

/** The messages of a run as this session may see them, on whichever way they go to it. */
export const followAs = (session: Session, request: FollowRequest, cleaner: Cleaner): Messages => {
  const messages = followClean(request, cleaner);
  return session.device === null ? messages : withoutQuestions(messages);
};

async function failureOf(cleaner: Cleaner, error: unknown) {
  const { code, message, retry } = await cleaner.failure(error);
  return { code, message, retry };
}

/** The messages in groups: what is there already comes together, and nothing waits for more. */
async function* groupsOf(messages: Messages): AsyncGenerator<StreamMessage[], void, undefined> {
  let next = messages.next();
  for (;;) {
    const first = await next;
    if (first.done === true) return;
    const group = [first.value];
    next = messages.next();
    // intentionally ignored: the same promise is waited for in the next round, and its failure is thrown there
    next.catch(() => undefined);
    while (group.length < MOST_AT_ONCE) {
      const step = await isThere(next);
      if (step === null || step.done === true) break;
      group.push(step.value);
      next = messages.next();
      // intentionally ignored: as above
      next.catch(() => undefined);
    }
    yield group;
  }
}

/** What a promise gives when it is done by now, or null. A failure waits for whoever asks next. */
const isThere = <T>(promise: Promise<T>): Promise<T | null> =>
  // intentionally ignored: the caller waits for the same promise again and gets the failure then
  Promise.race([promise.catch(() => null), new Promise<null>((done) => setImmediate(done, null))]);

/** The piece of the words of a model that a message has, or null. */
function pieceOf(message: StreamMessage): string | null {
  if (message.type !== "event" || message.event.event_type !== "token_delta") return null;
  const { text } = message.event.payload as { readonly text?: unknown };
  return typeof text === "string" ? text : null;
}

function withPiece(message: StreamMessage, text: string): StreamMessage {
  if (message.type !== "event") return message;
  const { event } = message;
  return { ...message, event: { ...event, payload: { ...event.payload, text } } as RunEvent };
}
const withoutPiece = (message: StreamMessage): StreamMessage =>
  pieceOf(message) === null ? message : withPiece(message, "");

/** The pieces that a reader has already. All of the last one was shown. */
function piecesOf(events: readonly RunEvent[]): readonly Piece[] {
  const texts = events.map((event) => pieceOf({ type: "event", event }));
  const pieces = texts.flatMap((text, at) =>
    text === null ? [] : [{ text, is_awaited: (texts[at + 1] ?? null) === null }],
  );
  return nearEnd(pieces);
}

function nearEnd(pieces: readonly Piece[]): readonly Piece[] {
  let bytes = 0;
  for (let at = pieces.length - 1; at >= 0; at -= 1) {
    bytes += Buffer.byteLength(pieces[at]?.text ?? "");
    if (bytes > MOST_CONTEXT) return pieces.slice(at + 1);
  }
  return pieces;
}
