/**
 * `approve ID` and `deny ID` (plan H12): the decision of the person about one question of the kernel. The person sees the exact effect
 * first. Without a terminal nothing is taken for a yes: a script says `--yes`, and names the revision that it has seen. The start of a program
 * of somebody else has no such word: only a person at a terminal can allow it (plan §8.6).
 */

import { isForOutside } from "@harness/orchestrator";
import {
  type ApprovalQuestion,
  askedChange,
  BRAND,
  type KernelClient,
  KernelError,
} from "@harness/protocol";
import { type FileAsked, filesAsked, togetherIn } from "@harness/tools";
import { type Given, numberOf } from "../arguments.ts";
import { askYes } from "../ask.ts";
import type { Command, Invocation } from "../command.ts";
import { PersonNeeded, UsageError } from "../errors.ts";
import { EXIT, type ExitCode } from "../exit.ts";
import { evolveApprove, evolveReject } from "../history/commands.ts";
import { languageOf } from "../history/language.ts";
import { hasPerson } from "../io.ts";
import { endWords } from "../runs.ts";
import { proposedJob } from "../show/proposed-job.ts";
import { questionText } from "../show/question.ts";
import { decisionOn } from "../work/decision.ts";
import { taskWordsOf } from "../work/job-words.ts";

const REVISION = { revision: { type: "string" } } as const;

export const approve: Command = {
  name: "approve",
  places: ["ID"],
  options: { yes: { type: "boolean", short: "y" }, ...REVISION },
  summary:
    "allow one action that a run has asked for, or accept a change of the harness that waits for you",
  help: `ID is the short code or the whole ID of the question.
  -y, --yes       do not ask again. Needed where there is no terminal. It does not count for the start of a program of somebody else
  --revision N    only when the question still has revision N`,
  run: (invocation) => decide(invocation, true),
};

export const deny: Command = {
  name: "deny",
  places: ["ID"],
  options: REVISION,
  summary:
    "refuse one action that a run has asked for, or a change of the harness that waits for you",
  help: `ID is the short code or the whole ID of the question.
  --revision N    only when the question still has revision N`,
  run: (invocation) => decide(invocation, false),
};

const UNDECIDED = "nothing was decided. The question still waits";

async function decide(invocation: Invocation, isYes: boolean): Promise<ExitCode> {
  const { given, output, kernel, look } = invocation;
  const owner = await kernel.owner();
  const question = await find(owner, given.places[0] ?? "");
  const { approval } = question;
  const wanted = numberOf(given, "revision");
  if (wanted !== undefined && wanted !== approval.decision_revision) {
    throw new UsageError(
      `the question has revision ${approval.decision_revision} now, not ${wanted}. Look at it again`,
    );
  }
  const change = askedChange(approval);
  if (change !== null) {
    // Here the person has room for the whole change, so a yes is the one that `evolve approve` asks for.
    const options = isYes ? given.options : { ...given.options, yes: true };
    const about = { ...invocation, given: { ...given, places: [change], options } };
    return (isYes ? evolveApprove : evolveReject).run(about);
  }
  if (isYes) {
    const files = await filesAsked(owner, approval);
    const isForPerson = await isStrange(owner, question);
    if (!(await isConfirmed(invocation, given, { question, files, isForPerson })))
      throw new PersonNeeded(UNDECIDED);
  }
  const answer = await owner
    .call("trust.approval_resolve", decisionOn(approval, isYes))
    .catch(async (error: unknown) => {
      throw await whyNoMore(owner, approval, error);
    });
  const job = proposedJob(question);
  if (job !== null && isYes) {
    output.result(answer, () => look.good(taskWordsOf(languageOf(invocation.io.env)).saved(job)));
    return EXIT.success;
  }
  output.result(answer, () =>
    isYes
      ? look.good(`✓ allowed once: ${approval.summary}`)
      : look.bad(`✗ refused: ${approval.summary}`),
  );
  const { questions } = await owner.call("trust.approval_list", {});
  const mark = togetherIn(approval);
  const left = questions.filter((one) => mark !== null && togetherIn(one.approval) === mark);
  // One answer of the model has brought them together, and its calls begin when each has its answer (D291).
  if (left.length > 0)
    output.note(
      `the run goes on when these have an answer, too: ${left.map((one) => one.short_code).join(", ")}`,
    );
  return EXIT.success;
}

/**
 * While the question stood here, another window may have answered it, or its run has ended. The kernel only says that this answer does not
 * fit any more, and a person wants to know what became of the question.
 */
async function whyNoMore(
  owner: KernelClient,
  { approval_id, run_id }: ApprovalQuestion["approval"],
  error: unknown,
): Promise<unknown> {
  if (!(error instanceof KernelError) || run_id === undefined || run_id === null) return error;
  const { questions } = await owner.call("trust.approval_list", {});
  if (questions.some(({ approval }) => approval.approval_id === approval_id)) return error;
  const { run, approvals } = await owner.call("run.review", { run_id });
  const given = approvals.answers.find((one) => one.approval_id === approval_id)?.status;
  const became =
    given === "denied"
      ? "it was refused already"
      : given === "approved"
        ? "it was allowed already"
        : run.receipt === undefined
          ? null
          : `its run has ended (${endWords(run)})`;
  return became === null
    ? error
    : new UsageError(`this question waits no more: ${became}. Your answer changed nothing`);
}

interface ToConfirm {
  readonly question: ApprovalQuestion;
  /** Those that it would change, with every line. */
  readonly files: readonly FileAsked[] | null;
  readonly isForPerson: boolean;
}

async function isConfirmed(
  { io, output, look }: Invocation,
  given: Given,
  { question, files, isForPerson }: ToConfirm,
): Promise<boolean> {
  output.note(questionText(question, look, files));
  if (given.options.yes === true && !isForPerson) return true;
  if (!hasPerson(io)) {
    throw new PersonNeeded(
      isForPerson
        ? `only you can say yes to a program of somebody else, at a terminal: ${BRAND.command} approve ${question.short_code}`
        : "nobody can be asked here. Look at the lines above and add --yes",
    );
  }
  const isJob = proposedJob(question) !== null;
  return askYes(
    io,
    isJob ? taskWordsOf(languageOf(io.env)).question : "Allow this once?",
    UNDECIDED,
  );
}

/** Whether the run that asks is one of a program of somebody else. */
async function isStrange(owner: KernelClient, { approval }: ApprovalQuestion): Promise<boolean> {
  const { run_id } = approval;
  if (run_id === undefined || run_id === null) return false;
  return isForOutside((await owner.call("run.get", { run_id })).contract.privacy);
}

async function find(owner: KernelClient, typed: string): Promise<ApprovalQuestion> {
  const { questions, tampered, fault } = await owner.call("trust.approval_list", {});
  const word = typed.toUpperCase();
  const found = questions.find(
    ({ approval, short_code }) => approval.approval_id === typed || short_code === word,
  );
  if (found !== undefined) return found;
  if (tampered.includes(typed)) {
    throw new UsageError("this question was changed after it was asked. It cannot be answered");
  }
  if (fault !== null) throw new UsageError(`the questions cannot be read (${fault})`);
  const codes = questions.map(({ short_code }) => short_code);
  throw new UsageError(
    codes.length === 0
      ? `no question waits, so there is no "${typed}"`
      : `no question "${typed}" waits. Open: ${codes.join(", ")}`,
  );
}
