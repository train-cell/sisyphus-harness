/** A run as server-sent events (plan Appendix C). The browser says with `Last-Event-ID` which event it has, and the next one follows. */
import { badRequest, failureOf } from "../errors.ts";
import type { PhoneMessage, StreamMessage } from "../wire.ts";

/** What a stream carries: the messages of a run, or the ones that a phone gets of it. */
type Told = StreamMessage | PhoneMessage;

/** A connection on which nothing comes looks like a dead one, to the browser and to everything in between. */
export const ALIVE_MS = 15_000;

/** The number of an event. An empty one means the beginning. */
export function cursorIn(header: string | undefined): number {
  if (header === undefined || header === "") return 0;
  if (!/^\d{1,15}$/.test(header))
    throw badRequest("Last-Event-ID has to be the number of an event");
  return Number(header);
}

/** One message as text. Only what moves the cursor has an ID, so a reader that comes back goes on at the right place. */
export function sseOf(message: Told): string {
  const { type, ...rest } = message;
  const id =
    message.type === "event"
      ? message.event.run_seq
      : message.type === "reset"
        ? message.cursor
        : null;
  // JSON has no line ends of its own, so each message is one line.
  return `${id === null ? "" : `id: ${id}\n`}event: ${type}\ndata: ${JSON.stringify(rest)}\n\n`;
}

interface SseEnds {
  /** Aborted here when the stream is over, for whatever reason. The caller stops its source then. */
  readonly end: AbortController;
  /** The session has ended, and the stream with it. */
  readonly revoked: AbortSignal;
  readonly aliveMs?: number;
}

/**
 * The body of the answer. It asks for the next message only when the browser has taken the one before it, so a slow browser waits here
 * and the buffer behind it decides what is dropped.
 */
export function sseBody(
  messages: AsyncGenerator<Told, void, undefined>,
  { end, revoked, aliveMs = ALIVE_MS }: SseEnds,
): ReadableStream<Uint8Array> {
  const bytes = new TextEncoder();
  let next: Promise<IteratorResult<Told, void>> | null = null;
  let onRevoked: () => void = () => undefined;
  const over = () => {
    revoked.removeEventListener("abort", onRevoked);
    end.abort();
  };
  return new ReadableStream<Uint8Array>(
    {
      start(controller) {
        onRevoked = () => {
          if (end.signal.aborted) return;
          over();
          controller.close();
        };
        revoked.addEventListener("abort", onRevoked, { once: true });
      },
      async pull(controller) {
        next ??= messages.next();
        try {
          const step = await within(next, aliveMs);
          if (end.signal.aborted) return;
          if (step === null) {
            controller.enqueue(bytes.encode(": alive\n\n"));
            return;
          }
          next = null;
          if (step.done !== true) {
            controller.enqueue(bytes.encode(sseOf(step.value)));
            return;
          }
        } catch (error) {
          if (end.signal.aborted) return;
          controller.enqueue(bytes.encode(sseOf({ type: "failure", error: failureOf(error) })));
        }
        over();
        controller.close();
      },
      cancel: over,
    },
    { highWaterMark: 1 },
  );
}

/** Null when it takes longer. The promise goes on and can be asked again. */
export async function within<T>(promise: Promise<T>, ms: number): Promise<T | null> {
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<null>((done) => {
    timer = setTimeout(done, ms, null);
  });
  try {
    return await Promise.race([promise, late]);
  } finally {
    clearTimeout(timer);
  }
}
