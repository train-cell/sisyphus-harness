/**
 * From the word of the kernel to a yes or a no (plan §6.2): what the rules leave open goes to the approver, and some of its
 * answers count only together with an approval in the kernel.
 */
import { KernelError } from "@harness/protocol";
import type { TaskContract } from "@harness/runtime";
import { codeOf, messageOf } from "../errors.ts";
import type { KernelAccess } from "../kernel/access.ts";
import { visible } from "../text.ts";
import { type ActionRequest, COMMANDS } from "../tool.ts";
import type { Approver, PermissionAnswer, Question } from "./approver.ts";

export type Decision =
  | {
      readonly allow: true;
      /** For the kernel, which uses it once. */
      readonly approvalId?: string;
    }
  | { readonly allow: false; readonly code: string; readonly reason: string };

export type Refusal = Extract<Decision, { allow: false }>;

export interface Judges {
  readonly contract: TaskContract;
  readonly kernel: KernelAccess;
  readonly approver?: Approver;
}

export interface OpenQuestion {
  readonly tool: string;
  readonly summary: string;
  /** Null when only a hook asks. */
  readonly request: ActionRequest | null;
  readonly answer: PermissionAnswer | null;
  readonly hookAsk: string | null;
  /** About files, for the kernel. */
  readonly files?: Question["files"] | undefined;
  readonly wallMs?: number | undefined;
  readonly background?: boolean | undefined;
  readonly call?: string | undefined;
  readonly alike?:
    | ((first: Question, signal: AbortSignal) => Promise<readonly Question[]>)
    | undefined;
}

/** The question as whoever answers it reads it. `inKernel` and `whom` as below. */
export function questionOf(
  contract: TaskContract,
  { tool, summary, request, answer, hookAsk, files, wallMs, background, call }: OpenQuestion,
  inKernel: boolean,
  whom?: "person",
): Question {
  return {
    contract,
    tool,
    summary: visible(summary),
    request,
    reason: [hookAsk, answer?.reason].filter((why) => why != null).join("; "),
    answeredBy: whom ?? answer?.answered_by ?? "review",
    ring: answer?.ring ?? null,
    inKernel: inKernel && request !== null && COMMANDS.includes(request.permission),
    ...(files === undefined ? {} : { files }),
    ...(wallMs === undefined ? {} : { wallMs }),
    ...(background === true ? { background: true } : {}),
    ...(hookAsk === null ? {} : { byHook: true as const }),
    ...(call === undefined ? {} : { call }),
  };
}

/**
 * `inKernel`: the kernel starts the command of the request itself, and looks at the approval while it does. `whom`: only this
 * one may answer, although the rules would let another one.
 */
export async function askSomebody(
  { contract, approver }: Omit<Judges, "kernel">,
  open: OpenQuestion,
  inKernel: boolean,
  signal: AbortSignal,
  whom?: "person",
): Promise<Decision> {
  const question = questionOf(contract, open, inKernel, whom);
  const { reason, request, files, inKernel: isCommand } = question;
  if (approver === undefined) {
    return no("ERR_APPROVAL_REQUIRED", `somebody has to allow this first: ${reason}`);
  }
  const answeredBy = open.answer?.answered_by ?? "review";
  const { alike } = open;
  const later = alike && { alike: (stop: AbortSignal) => alike(question, stop) };
  const asked = approver.ask({ ...question, ...later }, signal);
  const given = await (files === undefined ? asked : asked.catch(notKept));
  if ("allow" in given) return given;
  // Nobody was there to say yes: the record shows it, so a trial counts the command as chosen (D47).
  if (!given.yes) {
    const code = given.nobody === true ? "ERR_NOBODY_TO_ASK" : "ERR_APPROVAL_DENIED";
    return no(code, `it was not allowed: ${given.reason}`);
  }
  const isKept = isCommand || (files !== undefined && request !== null);
  const { approvalId } = given;
  if (isKept && approvalId !== undefined) return { allow: true, approvalId };
  if (!isCommand && (request === null || answeredBy !== "person")) return { allow: true };
  // What only a person may allow has to be in the kernel: a yes that this process claims is no yes of a person.
  const text = `only a person can allow this, and the kernel has no approval for it: ${reason}`;
  return no("ERR_APPROVAL_REQUIRED", text);
}

const ABOUT_FILES = new Set(["ERR_APPROVAL_DRIFT", "ERR_CONTRACT_RULE", "ERR_DENIED"]);

/**
 * The kernel looks at the files itself when it asks, and keeps no question about one that is another one by then. The model hears that, and the run
 * goes on.
 */
function notKept(error: unknown): Refusal {
  const code = codeOf(error, "");
  const isAnswer = error instanceof KernelError && error.outcome === "answered";
  if (!isAnswer || !ABOUT_FILES.has(code)) throw error;
  return no(code, messageOf(error));
}

export type Asked = Pick<OpenQuestion, "request" | "answer">;

/**
 * An answer can take minutes, and the rules of now count, not those of before the question. A yes also answers only what was
 * asked: when the rules now want another one, it is none.
 */
export async function rulesChanged(
  kernel: KernelAccess,
  requests: readonly ActionRequest[],
  asked: readonly Asked[],
  signal: AbortSignal,
): Promise<Refusal | null> {
  for (const request of requests) {
    const now = await kernel.check(request, signal);
    if (now.verdict === "deny") return denied(now);
    const before = asked.find((question) => question.request === request)?.answer;
    if (now.verdict === "ask" && before?.answered_by !== now.answered_by) {
      const text = `the rules changed while somebody answered, and now they ask again: ${now.reason}`;
      return no("ERR_APPROVAL_REQUIRED", text);
    }
  }
  return null;
}

interface About {
  readonly tool: string;
  readonly summary: string;
  readonly request: ActionRequest;
}

/**
 * Whether something may happen that is no call of a tool, for example a connection. `whom`: only this one may answer, also when the rules would
 * ask nobody.
 */
export async function mayHappen(
  judges: Judges,
  about: About,
  signal: AbortSignal,
  whom?: "person",
): Promise<Decision> {
  const answer = await judges.kernel.check(about.request, signal);
  if (answer.verdict === "deny") return denied(answer);
  if (answer.verdict === "allow" && whom === undefined) return { allow: true };
  return askNow(judges, about, answer, signal, whom);
}

/**
 * Whether a program may start that the kernel does not hold in its sandbox. Its rules count on the sandbox, so their yes is
 * not enough here, and neither is that of a review: a person is asked each time. The kernel has no approval for such a start,
 * so the yes is the word of the approver. `summaryFor` hears whether the rules allow the command.
 */
export async function mayStartOutside(
  judges: Judges,
  about: Omit<About, "summary"> & { readonly summaryFor: (isAllowed: boolean) => string },
  signal: AbortSignal,
): Promise<Decision> {
  const answer = await judges.kernel.check(about.request, signal);
  if (answer.verdict === "deny") return denied(answer);
  const summary = about.summaryFor(answer.verdict === "allow");
  return askNow(judges, { ...about, summary }, answer, signal, "person");
}

/**
 * Whether the kernel may start a program outside of its sandbox that gets stored keys. The kernel writes the question and keeps the yes, and
 * it uses that yes when it starts the program. `summary` stands where nobody can be asked.
 */
export async function mayStartWithKeys(
  judges: Judges,
  about: About,
  signal: AbortSignal,
): Promise<Decision> {
  const answer = await judges.kernel.check(about.request, signal);
  if (answer.verdict === "deny") return denied(answer);
  return askNow(judges, about, answer, signal, "person", true);
}

async function askNow(
  judges: Judges,
  { tool, summary, request }: About,
  answer: PermissionAnswer,
  signal: AbortSignal,
  answeredBy?: "person",
  inKernel = false,
): Promise<Decision> {
  const question = { tool, summary, request, answer, hookAsk: null };
  const decision = await askSomebody(judges, question, inKernel, signal, answeredBy);
  if (!decision.allow) return decision;
  return (await rulesChanged(judges.kernel, [request], [question], signal)) ?? decision;
}

export function denied(answer: PermissionAnswer): Refusal {
  const code = answer.ring === "ring_0" ? "ERR_RING0" : "ERR_DENIED";
  return no(code, `${answer.reason} (${answer.rule_id})`);
}

export const no = (code: string, reason: string): Refusal => ({ allow: false, code, reason });
