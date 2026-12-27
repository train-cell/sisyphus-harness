/**
 * What the lasting program asks of the channel program that it has started, and what that one answers: after a sleep, reach your channel again and
 * look up what is uncertain. It goes over the channel that Node gives to a child. That channel ends with either of the two, so an answer that
 * cannot come any more is noticed at once.
 */
import type { ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";

interface Ask {
  readonly ask: "wake";
  readonly id: string;
  readonly slept_ms: number;
}
interface Answer {
  readonly woke: string;
  /** Whether the channel was reached. */
  readonly reached: boolean;
}

/** What may come over the channel is read, never taken as it is: Node, or a tool around it, sends messages of its own. */
const isAsk = (said: unknown): said is Ask => {
  const { ask, id, slept_ms } = (said ?? {}) as Partial<Record<string, unknown>>;
  return ask === "wake" && typeof id === "string" && typeof slept_ms === "number";
};
const isAnswer = (said: unknown, id: string): said is Answer => {
  const { woke, reached } = (said ?? {}) as Partial<Record<string, unknown>>;
  return woke === id && typeof reached === "boolean";
};

/** Asks the child. False when it could not reach its channel, when it ends, and when it has said nothing within this time. */
export function askToWake(
  child: ChildProcess,
  sleptMs: number,
  withinMs: number,
): Promise<boolean> {
  if (!child.connected) return Promise.resolve(false);
  const id = randomUUID();
  return new Promise((done) => {
    const end = (reached: boolean) => {
      clearTimeout(timer);
      child.off("message", hear);
      child.off("disconnect", gone);
      child.off("error", gone);
      done(reached);
    };
    const hear = (said: unknown) => {
      if (isAnswer(said, id)) end(said.reached);
    };
    const gone = () => end(false);
    const timer = setTimeout(gone, withinMs);
    child.on("message", hear);
    child.once("disconnect", gone);
    child.once("error", gone);
    // Before the child listens the message waits for it.
    child.send({ ask: "wake", id, slept_ms: sleptMs } satisfies Ask, (error) => {
      if (error !== null) gone();
    });
  });
}

/** The program that has started this one, as this one sees it. */
export interface Parent {
  /** What to do after a sleep. The answer says whether the channel was reached. */
  onWake(wake: (sleptMs: number) => Promise<boolean>): void;
}

export function parentOf(own: NodeJS.Process): { readonly parent?: Parent } {
  if (own.send === undefined) return {};
  const onWake: Parent["onWake"] = (wake) => {
    own.on("message", (said: unknown) => {
      if (!isAsk(said)) return;
      void wake(said.slept_ms)
        // intentionally ignored: the channel has noted its own error, and "not reached" is all that the other program can use
        .catch(() => false)
        .then((reached) => {
          const answer: Answer = { woke: said.id, reached };
          // intentionally ignored: whoever has asked is gone, so nobody waits for the answer
          if (own.connected) own.send?.(answer, undefined, undefined, () => undefined);
        });
    });
    // Waiting for a question is no reason to stay: this program ends when its own work has ended.
    own.channel?.unref();
  };
  return { parent: { onWake } };
}
