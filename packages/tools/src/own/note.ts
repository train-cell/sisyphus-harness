/**
 * `note`: keeps something for later conversations about this project (plan §9.1). A fact, a way to do something and a correction wait for
 * the user, and until then nobody finds them. Only a note of the day counts at once.
 */
import { ToolError } from "../errors.ts";
import { sha256Of } from "../files/text-file.ts";
import { byForm } from "../run/redact.ts";
import type { Outcome, Seen, Tool } from "../tool.ts";
import { ASK_TIMEOUT_MS, askMemory, HARNESS, type MemoryDesk, strange } from "./memory.ts";

const MOST_TITLE = 200;
const MOST_TEXT = 8_000;
const MEMORY_NOTE = "memory_note";
/** The layers of the memory, in the words of the tool. A working note ends after days, and what it is for stands in the conversation. */
const LAYERS = { day: "episodic", fact: "semantic", how: "procedural" } as const;
type Kind = keyof typeof LAYERS;
/** Whoever reads the note later sees that no person wrote it. Two conversations never confirm such a note (the kernel's rule). */
const ORIGIN = "curator_job";

export interface NoteDesk {
  readonly memory: MemoryDesk | null;
  /** Whether the model of this run works on this computer. The contract can allow another one all the same. */
  readonly worksHere: boolean;
  /** Whether one of the secrets that are stored here stands in a text. */
  hasSecret(texts: readonly string[]): Promise<boolean>;
}

export function noteTool({ memory, worksHere, hasSecret }: NoteDesk): Tool {
  return {
    name: "note",
    source: HARNESS,
    toolClass: "memory",
    changes: true,
    line: "Keeps a note for later conversations about this project (remember, σημείωσε, θυμήσου)",
    description:
      "Keeps a note for later conversations about this project. Kinds: day, what happened or was decided today; fact, something that stays true; how, a way to do something. A fact, a how and every correction wait for the user's yes. Search first, and write only what somebody will need again, never a secret. To correct a note, give its ID in corrects.",
    parameters: {
      type: "object",
      properties: {
        kind: { type: "string", enum: Object.keys(LAYERS) },
        title: { type: "string", minLength: 1, maxLength: MOST_TITLE },
        text: { type: "string", minLength: 1, maxLength: MOST_TEXT },
        about: { type: "string", minLength: 1, maxLength: MOST_TITLE },
        corrects: { type: "string", minLength: 1, maxLength: 128 },
      },
      required: ["kind", "title", "text"],
      additionalProperties: false,
    },
    limits: { timeoutMs: ASK_TIMEOUT_MS },
    asks: async () => [{ permission: "memory_write", tool_class: "memory" }],
    async prepare(values, { contract, signal }) {
      const kind = values.kind as Kind;
      const corrects = values.corrects === undefined ? "" : String(values.corrects);
      const claim = {
        ...{ project: contract.project.project_id, layer: LAYERS[kind], origin: ORIGIN },
        ...{ title: String(values.title).trim(), body: String(values.text).trim() },
        ...(values.about === undefined ? {} : { about: String(values.about) }),
      };
      if (claim.title === "" || claim.body === "")
        throw new ToolError("ERR_TOOL_ARGUMENTS", "note: the title or the text is empty", "none");
      checkKind(kind, corrects, worksHere || contract.privacy.local_only);
      const words = [claim.title, claim.body, claim.about ?? ""];
      // The kernel knows the stored ones, and the others are known by their form.
      if (words.some((text) => byForm(text) !== text) || (await hasSecret(words))) {
        const text =
          "there is a secret in it, and notes are plain files. Write where it is kept instead";
        throw new ToolError("ERR_HAS_SECRET", text, "none");
      }
      const note_id = await askMemory(memory, "name_of", { claim, corrects }, signal).catch(
        noSuchNote,
      );
      if (typeof note_id !== "string") throw strange("name_of");
      const [op, more] = corrects === "" ? ["remember", {}] : ["correct", { note: corrects }];
      const wish = { claim, session: contract.session_id, ...more };
      return {
        summary: `${corrects === "" ? "keep" : `correct ${corrects} with`} a note (${kind}): ${claim.title}: ${claim.body}`,
        effects: [{ kind: MEMORY_NOTE, target: note_id, after_sha256: digestOf(claim) }],
        run: async ({ signal }) =>
          kept(await askMemory(memory, op, wish, signal, { changes: true })),
      };
    },
    async probe(effect, contract, signal): Promise<Seen> {
      if (effect.kind !== MEMORY_NOTE || memory === null) return "unknown";
      const wish = { note: effect.target };
      const seen = await askMemory(memory, "inspect", wish, signal).catch((error: unknown) =>
        error instanceof ToolError && error.code === "ERR_NOT_FOUND" ? null : undefined,
      );
      if (seen === null) return "not_applied";
      const { note, members, body } = (seen ?? {}) as Partial<Inspected>;
      if (note?.project_id !== contract.project.project_id) return "unknown";
      const title = members?.title ?? "";
      const now = digestOf({ title, body: (body ?? "").trim() });
      return now === effect.expected_after_sha256 ? "applied" : "unknown";
    },
  };
}

interface Inspected {
  readonly note: { readonly project_id: string };
  readonly members: { readonly title?: string };
  readonly body: string;
}

const digestOf = ({ title, body }: { readonly title: string; readonly body: string }): string =>
  sha256Of(Buffer.from(JSON.stringify([title, body])));

/** What would count at once although a person has to see it first. */
function checkKind(kind: Kind, corrects: string, staysHere: boolean): void {
  if (kind !== "day") return;
  const why =
    corrects !== ""
      ? "a correction is a fact or a how, because it waits for the user"
      : staysHere
        ? "this conversation stays on this computer, and a note of the day is read by every model at once. Keep it as a fact or a how: then the user sees it first"
        : null;
  if (why !== null) throw new ToolError("ERR_APPROVAL_REQUIRED", why, "none");
}

/** Whether another project has a note with this ID is nobody's business here. */
function noSuchNote(error: unknown): never {
  if (error instanceof ToolError && ["ERR_DENIED", "ERR_NOT_FOUND"].includes(error.code))
    throw new ToolError("ERR_NOT_FOUND", "this project has no such note to correct", "none");
  throw error;
}

function kept(answer: unknown): Outcome {
  const { note, is_new, waits } = (answer ?? {}) as {
    readonly note?: { readonly note_id?: unknown };
    readonly is_new?: unknown;
    readonly waits?: unknown;
  };
  const id = note?.note_id;
  if (typeof id !== "string" || typeof is_new !== "boolean" || typeof waits !== "string")
    throw strange("the note", "unknown");
  const what = is_new ? `The note ${id} is kept.` : `The note ${id} was there already.`;
  const then =
    waits === ""
      ? "It is found from now on in this project."
      : "It waits for the user: nobody finds it before they say yes.";
  return {
    ...{ ok: true, effect: "done", text: `${what} ${then}` },
    value: { note: id, is_new, waits: waits !== "" },
  };
}
