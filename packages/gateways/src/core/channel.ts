/**
 * One channel at work (plan §13): the transport brings messages, the gateway answers them, and the worker sends the answers. All three live
 * from what is in the kernel, so each of them can stop at any moment. What failed is noted and tried again: a channel must not fall silent
 * because of one error, and must not hide it either.
 */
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
}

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
  transport.onMessage(async (message) => {
    await gateway.receive(message);
    look();
  });
  await transport.connect();
  const loop = (async () => {
    while (!closed) {
      await step(() => gateway.start(look));
      await step(() => worker.drain());
      await pause();
    }
  })();
  return {
    close: async () => {
      closed = true;
      await transport.close();
      wake();
      await loop;
    },
  };
}
