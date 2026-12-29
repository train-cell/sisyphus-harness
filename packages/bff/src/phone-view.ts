/**
 * What a paired phone is given of the records that it shares with the page of this computer (plan §C "Home network", H13, H15). A phone can be
 * lost. So each record is made anew here from the names of the parts that the phone's page shows, and whatever else a record has, or gets
 * one day, stays at the computer: folders, commands, costs, notes of the owner, and the words of a question that this phone may not answer.
 */
import { ApiError } from "./errors.ts";
import type { PhoneMessage, PhoneRun, PhoneSession } from "./phone-wire.ts";
import type { Run, RunEvent, SessionList, StreamMessage } from "./wire.ts";

export const phoneSession = (
  {
    session_id,
    git_branch,
    mode,
    status,
    created_at,
    updated_at,
    name,
  }: SessionList["sessions"][number],
  project_name: string | null,
): PhoneSession => ({
  session_id,
  project_name,
  name,
  git_branch,
  mode,
  status,
  created_at,
  updated_at,
});

export const phoneRun = ({
  run_id,
  session_id,
  state,
  state_reason,
  created_at,
  updated_at,
  contract,
  receipt,
}: Run): PhoneRun => ({
  run_id,
  session_id,
  state,
  ...(state_reason === undefined ? {} : { state_reason }),
  created_at,
  updated_at,
  contract: {
    acceptance_checks: contract.acceptance_checks.map(({ check_id, kind }) => ({ check_id, kind })),
  },
  ...(receipt === undefined
    ? {}
    : {
        receipt: { checks: receipt.checks.map(({ check_id, outcome }) => ({ check_id, outcome })) },
      }),
});

type Names = readonly string[];
const CALL: Names = ["turn", "call", "tool", "summary"];
const RESULT: Names = ["turn", "call", "tool", "ok", "code"];

/** The parts of each event that the conversation on the phone is made of. */
const EVENTS: Readonly<Record<string, Names>> = {
  token_delta: ["text", "pruned"],
  tool_start: CALL,
  tool_result: RESULT,
  // That there is a question. What it asks, and its code, a phone gets only from the list of questions, which knows what it may see.
  approval_needed: ["approval_id"],
  done: ["terminal_state"],
  error: ["terminal_state", "message"],
};
/** The same for the notes of a run about itself, by their phase. */
const PHASES: Readonly<Record<string, Names>> = {
  // Words of the model for the person, as its text is. It asks for no right: such a question comes from the list alone.
  asks: ["question", "choices"],
  resumed: ["drop_text"],
  answer: ["refused"],
  retry: ["drop_text", "reason", "until", "pictures_left"],
  // The names as the person wrote them, and why one of them did not go along.
  attached: ["went", "stayed"],
  // How near, and nothing of how much it is.
  near_limit: ["limit", "percent"],
  // Whether it is the run itself that waits, or an agent of it, and which models are in memory: the page of the phone names those too.
  waits_for_turn: ["below", "loaded"],
  puts_out: ["below", "loaded"],
  loaded_unknown: ["below"],
  input: ["delivers", "role"],
  prompt_refused: ["delivers", "reason"],
  run_refused: ["reason"],
  inside_call: ["parent", "inside", "tool", "summary"],
  inside_result: ["parent", "inside", "tool", "ok", "code"],
  // How far, and none of the words of a server: they can name a folder.
  call_progress: ["turn", "call", "parent", "inside", "tool", "done", "of"],
  check: ["check_id", "outcome", "required"],
  repair: ["round"],
};
const NONE: Names = [];

/** Of an event that nobody has named here a phone hears that it was, and nothing of what is in it. */
function namesOf({ event_type, payload }: RunEvent): Names {
  if (event_type !== "status") return EVENTS[event_type] ?? NONE;
  const { phase } = payload as { readonly phase?: unknown };
  const own = typeof phase === "string" && Object.hasOwn(PHASES, phase) ? PHASES[phase] : NONE;
  return ["phase", "state", ...(own ?? NONE)];
}

function phoneEvent(event: RunEvent): RunEvent {
  const names = namesOf(event);
  const shown = Object.entries(event.payload).filter(([name]) => names.includes(name));
  return { ...event, payload: Object.fromEntries(shown) as RunEvent["payload"] };
}

export async function* forPhone(
  messages: AsyncGenerator<StreamMessage, void, undefined>,
): AsyncGenerator<PhoneMessage, void, undefined> {
  for await (const message of messages)
    if (message.type === "event") yield { ...message, event: phoneEvent(message.event) };
    else if (message.type === "reset") yield { ...message, run: phoneRun(message.run) };
    else if (message.type === "failure")
      yield { ...message, error: { ...message.error, message: AT_COMPUTER } };
    else yield message;
}

/** The page of the phone has words of its own for each code, so it loses nothing. */
const AT_COMPUTER = "this did not work now. The computer says more";

/**
 * `clean` is the failure without the stored secrets. The words of the kernel, of the system and of a command can also name a folder, so a
 * phone gets none of them. Our own refusals (`reason`) keep theirs.
 */
export const failureForPhone = (reason: unknown, clean: ApiError): ApiError =>
  reason instanceof ApiError
    ? clean
    : new ApiError(clean.status, clean.code, AT_COMPUTER, clean.retry);
