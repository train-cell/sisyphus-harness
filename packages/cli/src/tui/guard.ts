/**
 * Everything that can end the interface comes here as long as it has the terminal: signals, a terminal that is closed, and errors that
 * nobody has caught. Without this the program would end at once and leave the terminal as it is, without a cursor and without echo.
 */
import type { EventEmitter } from "node:events";

export interface Ending {
  /** `asked`: somebody has asked the program to end. `gone`: nobody reads any more. `broken`: an error in the program itself. */
  readonly why: "asked" | "gone" | "broken";
  readonly error?: unknown;
}

export interface Around {
  readonly program: EventEmitter;
  readonly stdin: EventEmitter;
  readonly stdout: EventEmitter;
  readonly stderr: EventEmitter;
}

export interface Hears {
  readonly onInterrupt: () => void;
  readonly onEnd: (ending: Ending) => void;
  /** Node.js would write it over the picture. */
  readonly onWarning: (warning: Error) => void;
  /** Every key is read as it is, so no person can end the input: when it ends, the terminal has gone. */
  readonly isRaw: boolean;
}

type Listener = (...values: unknown[]) => void;

/** Takes the place of who listened before, and gives it back when the result is called. */
export function guard({ program, stdin, stdout, stderr }: Around, hears: Hears): () => void {
  let isGone = false;
  const gone = () => {
    if (isGone) return;
    isGone = true;
    hears.onEnd({ why: "gone" });
  };
  const broken = (error: unknown) => hears.onEnd({ why: "broken", error });
  const taken: { on: EventEmitter; name: string; mine: Listener; before: Listener[] }[] = [];
  const take = (on: EventEmitter, name: string, mine: Listener) => {
    const before = on.rawListeners(name) as Listener[];
    for (const one of before) on.off(name, one);
    on.on(name, mine);
    taken.push({ on, name, mine, before });
  };
  take(program, "SIGINT", () => hears.onInterrupt());
  take(program, "SIGTERM", () => hears.onEnd({ why: "asked" }));
  take(program, "SIGHUP", gone);
  take(program, "uncaughtException", broken);
  take(program, "unhandledRejection", broken);
  take(program, "warning", (warning) => hears.onWarning(warning as Error));
  for (const stream of [stdin, stdout, stderr]) take(stream, "error", gone);
  if (hears.isRaw) take(stdin, "end", gone);
  return () => {
    for (const { on, name, mine, before } of taken) {
      // Every word to a terminal that has gone fails once more. Its listeners stay, so that this is no error of the program.
      if (isGone && name === "error") continue;
      on.off(name, mine);
      for (const one of before) on.on(name, one);
    }
  };
}
