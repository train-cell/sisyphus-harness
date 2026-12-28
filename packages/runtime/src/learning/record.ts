/**
 * Reads the rounds of a conversation out of the record of its runs. What a person said comes only from messages that the
 * record names as theirs. The output of a tool is never read: of a call only the arguments, and whether it worked.
 */
import type { AssistantMessage, Message } from "@earendil-works/pi-ai";
import type { JsonValue, KernelClient } from "@harness/protocol";
import { RuntimeError } from "../errors.ts";
import type { MemoryRunStore } from "../kernel/memory-store.ts";
import { digestIn, PIECE_BYTES, type Run, type RunEvent } from "../kernel/run-store.ts";
import { saidIn } from "../loop/journal.ts";
import type { Act, Round } from "./history.ts";

/** One run as the record has it. */
export interface RecordedRun {
  readonly run: Run;
  /** Without the frames of model text. */
  readonly events: readonly RunEvent[];
  /** The kept content of these handles. */
  read(handles: readonly string[]): Promise<string>;
}

type Payload = { readonly [name: string]: unknown };

/** A round while it is read. */
type Open = { -readonly [name in keyof Round]: Round[name] } & { acts: Act[] };

/** `earlierGoal` is the goal of the task before this one: a follow-up may have it in front of its own words. */
export async function roundsOf(
  { run, events, read }: RecordedRun,
  earlierGoal: string | null = null,
): Promise<Round[]> {
  const rounds: Open[] = [];
  const calls = new Map<string, { values: Payload; toolClass: string | null }>();
  const messageOf = async (payload: Payload): Promise<Message | null> => {
    const handles = payload.message;
    if (!Array.isArray(handles) || handles.length === 0) return null;
    return JSON.parse(await read(handles as string[])) as Message;
  };
  for (const { event_type, payload: given } of events) {
    const payload = given as Payload;
    const turn = typeof payload.turn === "number" ? payload.turn : 0;
    const round = rounds.at(-1);
    if (payload.phase === "input") {
      // What the program says itself, a failed check or the end of a job, has the role `program` and is nobody's word. In an older record it
      // has the role `steer`, but only a message of a person had waited for the run.
      const isHeard =
        payload.role === "user" || (payload.role === "steer" && payload.delivers !== undefined);
      const message = isHeard ? await messageOf(payload) : null;
      if (message === null) continue;
      const text = textOf(message);
      rounds.push({
        run_id: run.run_id,
        said: rounds.length === 0 ? ownWords(text, earlierGoal) : text,
        source: {
          session: run.session_id,
          turn,
          entry: typeof payload.entry_id === "string" ? payload.entry_id : null,
        },
        acts: [],
        answer: "",
        undone: [],
        failures: 0,
        checked: false,
        ended: run.state,
      });
    } else if (round === undefined) {
      // The work before the first word of the person, for example a start that failed.
    } else if (payload.phase === "answer") {
      const message = (await messageOf(payload)) as AssistantMessage | null;
      if (message === null || payload.refused !== undefined) continue;
      const said = saidIn(message);
      if (said.trim() !== "") round.answer = said;
      for (const part of message.content) {
        if (part.type !== "toolCall") continue;
        calls.set(`${turn} ${part.id}`, { values: part.arguments as Payload, toolClass: null });
      }
    } else if (event_type === "tool_start") {
      const call = calls.get(`${turn} ${payload.call_id}`);
      if (call !== undefined) call.toolClass = String(payload.tool_class);
    } else if (event_type === "tool_result") {
      const call = calls.get(`${turn} ${payload.call_id}`);
      // A command that nobody could allow never begins, but the model chose it, so it is an act (judge.ts `counted`).
      const isUnasked = payload.code === "ERR_NOBODY_TO_ASK";
      // Whoever says no to a command and then says what to use instead means the choice of that command.
      const isRefused = payload.code === "ERR_APPROVAL_DENIED";
      const isChosen = isUnasked || isRefused;
      // A call that never began did nothing. A refusal is a decision, and no failure to learn from.
      if (call === undefined || (call.toolClass === null && !isChosen)) continue;
      const ok = payload.ok === true;
      if (!ok && !isChosen) round.failures += 1;
      const code = typeof payload.code === "string" ? { code: payload.code } : {};
      const only = isUnasked ? { unasked: true as const } : {};
      const refused = isRefused ? { refused: true as const } : {};
      round.acts.push({
        ...actOf(call.toolClass ?? "", call.values),
        tool: String(payload.tool),
        ok,
        ...code,
        ...only,
        ...refused,
        turn,
      });
    } else if (payload.phase === "check" && payload.required === true) {
      const ok = payload.outcome === "passed";
      if (ok) round.checked = true;
      else round.failures += 1;
      const target = String(payload.check_id);
      const at = round.acts.at(-1)?.turn ?? 0;
      round.acts.push({ kind: "check", tool: "", target, text: "", ok, turn: at });
    }
  }
  return rounds;
}

/** What the person wrote now. */
function ownWords(goal: string, earlierGoal: string | null): string {
  if (earlierGoal === null || !goal.startsWith(`${earlierGoal}\n\n`)) return goal;
  return goal.slice(earlierGoal.length + 2);
}

function textOf({ content }: Message): string {
  if (typeof content === "string") return content;
  return content.flatMap((part) => (part.type === "text" ? [part.text] : [])).join("\n");
}

const LOOKS: ReadonlySet<string> = new Set(["read", "search"]);

function actOf(toolClass: string, values: Payload): Pick<Act, "kind" | "target" | "text" | "old"> {
  if (typeof values.command === "string") {
    return { kind: "command", target: values.command, text: "" };
  }
  const { path, ...rest } = values;
  const target = typeof path === "string" ? path : "";
  if (LOOKS.has(toolClass)) return { kind: "look", target, text: "" };
  const kind = target === "" ? "other" : "write";
  const text = writtenIn(rest as JsonValue).join("\n");
  const old = namedIn(rest as JsonValue).join("\n");
  return { kind, target, text, ...(old === "" ? {} : { old }) };
}

/** What a call names of the text that was there: it is found, and most often goes away. */
const FOUND: ReadonlySet<string> = new Set(["digest", "old", "times"]);
/** The places of one part of an edit. */
const PLACES: ReadonlySet<string> = new Set([...FOUND, "from", "to", "after"]);

/** Every text in the arguments of a call that it writes, for example each part of an edit. */
function writtenIn(value: JsonValue, passed = FOUND): string[] {
  if (typeof value === "string") return [value];
  if (typeof value !== "object" || value === null) return [];
  if (Array.isArray(value)) return value.flatMap((item) => writtenIn(item, PLACES));
  return Object.entries(value).flatMap(([name, item]) => {
    if (passed.has(name)) return [];
    if (name === "patch" && typeof item === "string") return addedBy(item);
    return writtenIn(item as JsonValue, passed);
  });
}

/** The old text of each part of an edit. */
function namedIn(value: JsonValue): string[] {
  if (typeof value !== "object" || value === null) return [];
  if (Array.isArray(value)) return value.flatMap(namedIn);
  return Object.entries(value).flatMap(([name, item]) => {
    if (name === "old" && typeof item === "string") return [item];
    return namedIn(item as JsonValue);
  });
}

/** The lines that a patch adds. */
const addedBy = (patch: string): string[] =>
  patch
    .split("\n")
    .flatMap((line) => (line.startsWith("+") && !line.startsWith("+++ ") ? [line.slice(1)] : []));

/** A run that was kept in memory. */
export function recordedIn(store: MemoryRunStore): RecordedRun {
  return {
    run: store.run,
    events: store.events.filter((event) => event.event_type !== "token_delta"),
    read: (handles) => store.read(handles),
  };
}

const EVENTS_PER_PAGE = 500;

/** A run in the kernel. It fails when a part of the record is no longer there. */
export async function recordedInKernel(system: KernelClient, runId: string): Promise<RecordedRun> {
  const run = await system.call("run.get", { run_id: runId });
  const events: RunEvent[] = [];
  for (let after = 0; ; ) {
    const page = await system.call("run.events", {
      run_id: runId,
      after_seq: after,
      limit: EVENTS_PER_PAGE,
    });
    if (page.reset !== undefined) {
      throw new RuntimeError("ERR_LEARN_RECORD", "the older events of this run are gone");
    }
    events.push(...page.events.filter((event) => event.event_type !== "token_delta"));
    if (page.last_seq <= after || page.last_seq >= page.head_seq) break;
    after = page.last_seq;
  }
  const project_id = run.contract.project.project_id;
  const read = async (handles: readonly string[]): Promise<string> => {
    const pieces: Buffer[] = [];
    for (const handle of handles) {
      const sha256 = digestIn(handle);
      const blob = await system.call("store.get_blob", {
        sha256,
        project_id,
        offset: 0,
        length: PIECE_BYTES,
      });
      pieces.push(Buffer.from(blob.data_hex, "hex"));
    }
    return Buffer.concat(pieces).toString("utf8");
  };
  return { run, events, read };
}
