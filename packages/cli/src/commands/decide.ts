/**
 * `approve ID` and `deny ID` (plan H12): the decision of the person about one question of the kernel. The person sees the exact effect
 * first. Without a terminal nothing is taken for a yes: a script says `--yes`, and names the revision that it has seen.
 */
import type { ApprovalQuestion, KernelClient } from "@harness/protocol";
import { type Given, numberOf } from "../arguments.ts";
import { askYes } from "../ask.ts";
import type { Command, Invocation } from "../command.ts";
import { PersonNeeded, UsageError } from "../errors.ts";
import { EXIT, type ExitCode } from "../exit.ts";
import { hasPerson } from "../io.ts";
import { questionText } from "../show/question.ts";

const REVISION = { revision: { type: "string" } } as const;

export const approve: Command = {
  name: "approve",
  places: ["ID"],
  options: { yes: { type: "boolean", short: "y" }, ...REVISION },
  summary: "allow one action that a run has asked for",
  help: `ID is the short code or the whole ID of the question.
  -y, --yes       do not ask again. Needed where there is no terminal
  --revision N    only when the question still has revision N`,
  run: (invocation) => decide(invocation, true),
};

export const deny: Command = {
  name: "deny",
  places: ["ID"],
  options: REVISION,
  summary: "refuse one action that a run has asked for",
  help: `ID is the short code or the whole ID of the question.
  --revision N    only when the question still has revision N`,
  run: (invocation) => decide(invocation, false),
};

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
  if (isYes && !(await isConfirmed(invocation, given, question))) {
    output.note("nothing was decided. The question still waits");
    return EXIT.personNeeded;
  }
  const answer = await owner.call("trust.approval_resolve", {
    approval_id: approval.approval_id,
    decision: isYes ? "approved" : "denied",
    decided_by: { kind: "owner", id: "owner" },
    decided_by_surface: "tui",
    decision_revision: approval.decision_revision,
    decided_utc: new Date().toISOString(),
  });
  output.result(answer, () =>
    isYes
      ? look.good(`✓ allowed once: ${approval.summary}`)
      : look.bad(`✗ refused: ${approval.summary}`),
  );
  return EXIT.success;
}

async function isConfirmed(
  { io, output, look }: Invocation,
  given: Given,
  question: ApprovalQuestion,
): Promise<boolean> {
  output.note(questionText(question, look));
  if (given.options.yes === true) return true;
  if (!hasPerson(io)) {
    throw new PersonNeeded("nobody can be asked here. Look at the lines above and add --yes");
  }
  return askYes(io, "Allow this once?");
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
