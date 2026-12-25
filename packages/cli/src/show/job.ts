/** The end of a background job, as one line for a person, in the person's language (plan R31). The terminal and the plain output of `run`
 * say the same line. A reader that does not know the phase says nothing: see the status handling of both. */
import type { JsonValue } from "@harness/protocol";
import { oneLine } from "@harness/tools/text";
import type { Language } from "../history/language.ts";

type Payload = { readonly [name: string]: JsonValue | undefined };

export interface JobLine {
  readonly tone: "quiet" | "warn";
  /** Without the bullet that a line of the run starts with. */
  readonly text: string;
}

const NAME: Record<Language, string> = {
  en: "The background job",
  el: "Η εργασία στο παρασκήνιο",
};

const HOW: Record<Language, Readonly<Record<string, (code: string) => string>>> = {
  en: {
    exited: (code) => `ended with exit code ${code}`,
    signal: (code) => `was ended by signal ${code}`,
    deadline: () => "was stopped at its time limit",
    output_limit: () => "was stopped because it wrote too much",
    stopped: () => "was stopped",
    lost: () => "was ended together with the kernel",
  },
  el: {
    exited: (code) => `τελείωσε με κωδικό εξόδου ${code}`,
    signal: (code) => `διακόπηκε από το σήμα ${code}`,
    deadline: () => "διακόπηκε στο χρονικό του όριο",
    output_limit: () => "διακόπηκε επειδή έγραψε πολλά",
    stopped: () => "διακόπηκε",
    lost: () => "τελείωσε μαζί με τον πυρήνα",
  },
};

/** Null when the event is none of a job's end, or what it says cannot be read. */
export function jobLine(payload: Payload, language: Language): JobLine | null {
  if (payload.phase !== "job") return null;
  const id = typeof payload.job_id === "string" ? oneLine(payload.job_id, 80) : "";
  const end = typeof payload.end === "string" ? payload.end : "";
  const how = Object.hasOwn(HOW[language], end) ? HOW[language][end] : undefined;
  if (id === "" || how === undefined) return null;
  const code = typeof payload.exit_code === "number" ? String(payload.exit_code) : "";
  const last = typeof payload.last_line === "string" ? oneLine(payload.last_line, 200) : "";
  const tail = last === "" ? "" : `: ${last}`;
  return {
    tone: end === "exited" && code === "0" ? "quiet" : "warn",
    text: `${NAME[language]} ${id} ${how(code)}${tail}`,
  };
}
