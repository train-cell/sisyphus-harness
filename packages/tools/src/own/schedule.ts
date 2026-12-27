/**
 * `schedule`: the model proposes a job for later or for every so often, and never makes one (plan §7.2 "Deferred tools", H9). The kernel asks
 * the person, and only their yes puts the job into the calendar. The question stays when the run has ended, so nobody waits for it here.
 */
import { ToolError } from "../errors.ts";
import { withoutRights } from "../run/pipeline.ts";
import { byForm } from "../run/redact.ts";
import type { Tool } from "../tool.ts";
import { HARNESS } from "./memory.ts";

const MOST_NAME = 60;
const MOST_WHEN = 200;
const MOST_TEXT = 4_000;
const LIMIT_MS = 60_000;
/** What the job does, in the words of the tool. */
const KINDS = ["remind", "look", "change"] as const;

export interface JobWanted {
  readonly name: string;
  /** The schedule, as the person would say it. */
  readonly when: string;
  /** remind: sends the text as it is. look: a run that reads and answers. change: a run in a copy of the project. */
  readonly kind: (typeof KINDS)[number];
  readonly text: string;
}

/** The question that waits now. */
export interface JobAsked {
  /** What the person types or taps to answer. */
  readonly code: string;
  readonly schedule: string;
  /** The first moments, on the clock of the person. */
  readonly next: readonly string[];
  readonly notes: readonly string[];
  readonly until: string;
}

export interface ScheduleDesk {
  /** Asks the person. A wish that no calendar can keep is refused with a reason that the model can act on. */
  propose(wanted: JobWanted): Promise<JobAsked>;
}

/**
 * It asks for no right of its own: `cron.propose` is judged by the kernel itself, against the contract of this run, and it changes nothing but
 * the list of open questions. The same proposal twice is one question, so a call that was cut off can be made again.
 */
export function scheduleTool(desk: ScheduleDesk): Tool {
  return withoutRights({
    name: "schedule",
    source: HARNESS,
    toolClass: "cron",
    changes: false,
    line: "Proposes a reminder or a job for later or for every day, and the user decides (schedule, remind, υπενθύμιση, κάθε μέρα)",
    description:
      "Proposes a job for the calendar, and the user says yes or no. Nothing is scheduled before that. Kinds: remind, sends the text to the user as it is; look, another agent reads this project at that time and answers what the text asks; change, another agent works on the text in a copy of the project, and its changes wait for the user. The agent knows nothing of this conversation, so say in the text all that it needs. Give when in plain words, such as: every day at 8, κάθε Δευτέρα στις 9, tomorrow at 17:30.",
    parameters: {
      type: "object",
      properties: {
        name: { type: "string", minLength: 1, maxLength: MOST_NAME },
        when: { type: "string", minLength: 1, maxLength: MOST_WHEN },
        kind: { type: "string", enum: [...KINDS] },
        text: { type: "string", minLength: 1, maxLength: MOST_TEXT },
      },
      required: ["name", "when", "kind", "text"],
      additionalProperties: false,
    },
    limits: { timeoutMs: LIMIT_MS },
    asks: async () => [],
    async prepare(values) {
      const wanted: JobWanted = {
        name: String(values.name).trim(),
        when: String(values.when).trim(),
        kind: values.kind as JobWanted["kind"],
        text: String(values.text).trim(),
      };
      const words = [wanted.name, wanted.when, wanted.text];
      if (words.includes(""))
        throw new ToolError("ERR_TOOL_ARGUMENTS", "schedule: one of the texts is empty", "none");
      // The kernel looks for the stored secrets, and the others are known by their form.
      if (words.some((text) => byForm(text) !== text))
        throw new ToolError(
          "ERR_HAS_SECRET",
          "there is a secret in it, and a job is kept for a long time. Leave it out",
          "none",
        );
      return {
        summary: `propose a job (${wanted.kind}): ${wanted.name}, ${wanted.when}`,
        effects: [],
        async run() {
          const asked = await desk.propose(wanted);
          const { code, schedule, next, notes, until } = asked;
          const text = [
            `The user is asked about the job "${wanted.name}": ${schedule}. It waits for their yes until ${until}, and nothing is scheduled before that. Tell them the code of the question: ${code}.`,
            ...(next.length === 0 ? [] : [`It would come at: ${next.join(", ")}.`]),
            ...notes,
          ].join("\n");
          return { ok: true, text, value: { ...asked, next: [...next], notes: [...notes] } };
        },
      };
    },
  });
}
