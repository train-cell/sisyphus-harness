/**
 * One channel at work (plan §13): the transport brings messages, the gateway answers them, and the worker sends the answers. All three live
 * from what is in the kernel, so each of them can stop at any moment. What failed is noted and tried again: a channel must not fall silent
 * because of one error, and must not hide it either.
 */
import { WakeRecovery, type WakeReport } from "../away/wake.ts";
import { GatewayError } from "./errors.ts";
import type { Gateway, GatewayEvent } from "./gateway.ts";
import type { ChannelTransport } from "./types.ts";
import type { OutboxWorker } from "./worker.ts";

export interface ChannelParts {
  readonly transport: ChannelTransport;
  readonly gateway: Gateway;
  readonly worker: OutboxWorker;
  readonly note: (event: GatewayEvent) => void;
  /** The pause between two looks at what waits. A new message is looked at without a pause. */
  readonly pauseMs?: number;
}

export interface RunningChannel {
  /**
   * Stops taking messages, and waits for the pass that runs now. An answer that is being made is not waited for: its message stays in the
   * kernel and is taken up by the next start.
   */
  close(): Promise<void>;
  /**
   * After a sleep of so long: the channel is reached again, and what was uncertain before the sleep is looked up. It is a step of the loop, in
   * place of its next pass, so there are never two passes at once. A channel that closes meanwhile rejects it.
   */
  wake(slept_ms: number): Promise<WakeReport>;
}

/** Somebody who has seen a sleep and waits for the recovery. */
interface Asked {
  readonly slept_ms: number;
  readonly done: (report: WakeReport) => void;
  readonly fail: (error: unknown) => void;
}

const isClosed = () => new GatewayError("ERR_CHANNEL_CLOSED", "the channel is closing");

export async function startChannel(parts: ChannelParts): Promise<RunningChannel> {
  const { transport, gateway, worker, note } = parts;
  const pauseMs = parts.pauseMs ?? 1_000;
  let closed = false;
  let wake = (): void => undefined;
  let isWoken = false;
  const look = (): void => {
    isWoken = true;
    wake();
  };
  const pause = (): Promise<void> =>
    new Promise((done) => {
      let timer: NodeJS.Timeout | undefined;
      const end = (): void => {
        clearTimeout(timer);
        // The pause is over, so a message that comes from now on is for the next one: this one must not take it.
        wake = () => undefined;
        isWoken = false;
        done();
      };
      if (isWoken || closed) return end();
      timer = setTimeout(end, pauseMs);
      wake = end;
    });
  const step = async (work: () => Promise<unknown>): Promise<void> => {
    try {
      await work();
    } catch (error) {
      const code = error instanceof Error && "code" in error ? String(error.code) : "ERR_INTERNAL";
      const detail = error instanceof Error ? error.message : String(error);
      note({ what: "loop_failed", code, detail });
    }
  };
  let asked: Asked[] = [];
  const closing = new AbortController();
  /** A pause between two tries to reach the channel. It ends with the channel, and then nothing is tried any more. */
  const wait = (ms: number): Promise<void> =>
    new Promise((done, fail) => {
      const stop = () => {
        clearTimeout(timer);
        fail(isClosed());
      };
      const timer = setTimeout(() => {
        closing.signal.removeEventListener("abort", stop);
        done();
      }, ms);
      if (closing.signal.aborted) stop();
      else closing.signal.addEventListener("abort", stop, { once: true });
    });
  const recovery = new WakeRecovery({ transport, worker, wait, random: Math.random });
  const recover = async (all: readonly Asked[]): Promise<void> => {
    try {
      const report = await recovery.wake(all.reduce((sum, { slept_ms }) => sum + slept_ms, 0));
      for (const { done } of all) done(report);
    } catch (error) {
      for (const { fail } of all) fail(error);
      if (!closed) throw error;
    }
  };
  transport.onMessage(async (message) => {
    await gateway.receive(message);
    look();
  });
  await transport.connect();
  const loop = (async () => {
    while (!closed) {
      const all = asked;
      asked = [];
      if (all.length > 0) await step(() => recover(all));
      await step(() => gateway.start(look));
      if (all.length === 0) await step(() => worker.drain());
      await pause();
    }
  })();
  return {
    close: async () => {
      closed = true;
      closing.abort();
      await transport.close();
      wake();
      await loop;
      for (const { fail } of asked) fail(isClosed());
    },
    wake: (slept_ms) =>
      new Promise((done, fail) => {
        if (closed) return fail(isClosed());
        asked.push({ slept_ms, done, fail });
        look();
      }),
  };
}
