/**
 * Whether the work of an external worker can count at all, before our checks and our review look at it. Its exit code and its words are no
 * reason in either direction: they only explain why there is nothing to look at.
 */
import type { CommandEnd } from "@harness/tools";
import { type Changed, measuresIn } from "./measure.ts";
import type { Said } from "./worker.ts";

export interface Problem {
  /** For the receipt. */
  readonly reason: string;
  /** For people, and for whoever tries the part after it. */
  readonly why: string;
  /** False when another try would end in the same way. */
  readonly again: boolean;
}

export interface Ran extends Changed {
  readonly end: Pick<CommandEnd, "end" | "code">;
  readonly wallMs: number;
  readonly said: Said;
  /** The part has checks of its own. Without them only a change can show that something was done. */
  readonly isChecked: boolean;
}

export function problemIn(ran: Ran): Problem | null {
  const { end, wallMs, files, isChecked } = ran;
  switch (end.end) {
    case "deadline":
      return ended(`it was ended after ${minutes(wallMs)}, and it had not come to its end`);
    case "output_limit":
      return ended("it was ended, because it has written more than 8 MiB");
    case "signal":
      return ended("it has died before its end");
    case "stopped":
      return ended("it was stopped");
  }
  if (files.length === 0 && !isChecked) return nothing(ran);
  const measures = measuresIn(ran);
  if (measures.length === 0) return null;
  return {
    ...{ reason: "external_changed_checks", again: true },
    why: `it has changed what its work is measured by: ${measures.slice(0, 10).join(", ")}. Somebody from outside may do that only when the part names these files`,
  };
}

const ended = (why: string): Problem => ({
  ...{ reason: "external_ended", why, again: true },
});
const minutes = (ms: number): string => {
  const whole = Math.round(ms / 60_000);
  return ms < 60_000 ? `${Math.round(ms / 1000)} s` : `${whole} min`;
};

function nothing({ end, said }: Ran): Problem {
  if (said.wantsSignIn)
    return {
      ...{ reason: "external_sign_in", again: false },
      why: "it has changed nothing, because it wants to sign in. Nobody gives it a password or a key here, and a command in the sandbox has no network and does not see your home folder, so it cannot do that by itself either",
    };
  // A shell says 127 for a name that it does not find, and 126 for a program that it cannot start.
  if (end.code === 126 || end.code === 127)
    return {
      ...{ reason: "external_not_found", again: false },
      why: "the program was not found, or something that it needs to start",
    };
  const why =
    said.trouble === null
      ? "it has changed nothing, whatever it says"
      : `it has changed nothing, and it says: ${said.trouble}`;
  return { reason: "external_no_work", why, again: true };
}
