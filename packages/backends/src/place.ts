/**
 * What the two tools for other places have in common (plan H9, D71). The owner has stored the places, and the model names one of them. The
 * kernel asks a person about every single command, writes every word of `docker` and `ssh` itself, and cleans up afterwards. So nothing here
 * decides what a place may do.
 */
import type { ContractTypes } from "@harness/protocol";
import type { Values } from "@harness/runtime";
import {
  type ActionRequest,
  type CommandEnd,
  type KernelAccess,
  type Outcome,
  type Tool,
  ToolError,
} from "@harness/tools";
import { outcomeOf, textOf } from "./outcome.ts";

export type Place = ContractTypes["Place"];
export type Container = Extract<Place, { kind: "container" }>;
export type Remote = Extract<Place, { kind: "remote" }>;

/** The program behind a place is not there or does not answer. */
export const AWAY = "ERR_SANDBOX_UNAVAILABLE";
const DEFAULT_MINUTES = 5;
/** As in the contract of a place. */
const MOST_MINUTES = 60;
/** As the kernel has it (`check_argv`). */
const MOST_WORDS = 32;
/** The end of a command after its time takes as long as Docker or the other computer needs. */
const AFTER_WALL_MS = 240_000;

interface About<P extends Place> {
  readonly name: string;
  readonly source: string;
  readonly permission: ActionRequest["permission"];
  readonly line: string;
  readonly description: string;
  readonly places: readonly P[];
  /** One line for the model about a place. */
  readonly tell: (place: P) => string;
  /** The code and the words for a command that has not begun, from what the kernel says about it. */
  readonly notBegun: (said: string) => readonly [code: string, text: string];
}

export function placeTool<P extends Place>(kernel: KernelAccess, about: About<P>): Tool {
  const { places } = about;
  const names = places.map(({ name }) => name);
  return {
    name: about.name,
    source: about.source,
    toolClass: "shell",
    changes: true,
    isUnlisted: true,
    line: about.line,
    description: [
      `${about.description} Ends after ${DEFAULT_MINUTES} minutes unless minutes says otherwise. The user is asked each time. Places:`,
      ...places.map(
        (place) => `- ${place.name}: ${about.tell(place)}, at most ${place.minutes} minutes`,
      ),
    ].join("\n"),
    parameters: {
      type: "object",
      properties: {
        place: { type: "string", enum: names },
        command: {
          type: "array",
          items: { type: "string", minLength: 1 },
          minItems: 1,
          maxItems: MOST_WORDS,
        },
        folder: { type: "string", minLength: 1 },
        minutes: { type: "integer", minimum: 1, maximum: MOST_MINUTES },
      },
      required: ["place", "command"],
      additionalProperties: false,
    },
    limits: { timeoutMs: MOST_MINUTES * 60_000 + AFTER_WALL_MS },
    async asks(values) {
      return [requestOf(values, about.permission)];
    },
    async prepare(values, _context, asks) {
      const [request] = asks;
      const place = places.find(({ name }) => name === values.place);
      if (request === undefined || place === undefined) {
        throw new ToolError("ERR_NOT_FOUND", "the user has no such place", "none");
      }
      const asked = typeof values.minutes === "number" ? values.minutes : DEFAULT_MINUTES;
      const wallMs = Math.min(asked, place.minutes) * 60_000;
      return {
        summary: `${about.name} in ${place.name}: ${JSON.stringify(request.command?.argv)}`,
        // The kernel writes down the effect itself, together with the yes that it uses.
        effects: [],
        wallMs,
        async run({ signal, approvalId }): Promise<Outcome> {
          const yes = approvalId === undefined ? {} : { approvalId };
          let end: CommandEnd;
          try {
            end = await kernel.command({ request, wallMs, ...yes }, signal);
          } catch (error) {
            // Any other refusal is one of the kernel, and what may have begun stays unknown.
            if (!(error instanceof ToolError) || error.effect !== "none" || error.code !== AWAY)
              throw error;
            return forPerson(error.code, error.message);
          }
          // Only the kernel knows whether it has begun. The words of a command could say anything about it.
          if (end.has_begun || end.end !== "exited") return outcomeOf(kernel, end);
          return forPerson(...about.notBegun(await textOf(kernel, end.stderr)));
        },
      };
    },
  };
}

/** Nothing has begun, and no model can change why: Docker does not run, the image is missing, a key is not let in. */
const forPerson = (code: string, text: string): Outcome => ({
  ...{ ok: false, code, text, effect: "none" },
  tellsPerson: true,
});

function requestOf(values: Values, permission: ActionRequest["permission"]): ActionRequest {
  return {
    permission,
    tool_class: "shell",
    target: String(values.place),
    command: { argv: (values.command as string[]).map(String) },
    folder: typeof values.folder === "string" ? values.folder : ".",
  };
}
