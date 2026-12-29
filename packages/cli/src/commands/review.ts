/** `review RUN`: what a person needs before a decision: contract, effects, open questions, answers and checks (plan H12). */
import type { MethodResults } from "@harness/protocol";
import { type FileAsked, filesAsked } from "@harness/tools";
import type { Command } from "../command.ts";
import { EXIT, exitOfRun } from "../exit.ts";
import { findRun, openStateText, withoutLostAccounts } from "../runs.ts";
import { FIRST_LINES } from "../show/asked-files.ts";
import { contractText } from "../show/contract.ts";
import { fit, type Look, localTime, table } from "../show/look.ts";
import { questionText } from "../show/question.ts";
import { receiptText } from "../show/receipt.ts";

type Review = MethodResults["run.review"];

export const review: Command = {
  name: "review",
  places: ["RUN"],
  options: {},
  summary: "what a run may do, what it has changed, and what waits for you",
  help: `RUN is an ID, the beginning of one, or "last".`,
  async run({ given, output, kernel, look }) {
    const owner = await kernel.owner();
    const run_id = await findRun(owner, given.places[0] ?? "");
    const asked = await owner.call("run.review", { run_id });
    const { is_lost, run } = asked;
    const system = await kernel.system();
    const [told] = await withoutLostAccounts(system, [{ is_lost, session_id: run.session_id }]);
    const found = { ...asked, is_lost: told?.is_lost === true };
    const { questions } = found.approvals;
    const files = await Promise.all(questions.map(({ approval }) => filesAsked(owner, approval)));
    output.result(found, () => reviewText(found, files, look));
    return found.approvals.questions.length > 0 ? EXIT.personNeeded : exitOfRun(found.run);
  },
};

/** `files`: of each open question, those that it would change. */
function reviewText(
  { run, is_lost, effects, approvals }: Review,
  files: readonly (readonly FileAsked[] | null)[],
  look: Look,
): string {
  const parts = [contractText(run.contract, look)];
  if (effects.length > 0) {
    const rows = effects.map(({ kind, state, target }) => [
      state,
      kind.replaceAll("_", " "),
      target,
    ]);
    parts.push(`${look.strong("Changes")}\n${table(rows, look.width)}`);
  }
  if (approvals.answers.length > 0) {
    const rows = approvals.answers.map((answer) => [
      answer.status,
      answer.review === null ? (answer.answered_by?.kind ?? "nobody") : answer.review.model,
      answer.used_at === null ? "not used" : localTime(answer.used_at),
      answer.review === null ? answer.summary : `${answer.summary} (${answer.review.reason})`,
    ]);
    parts.push(`${look.strong("Answers")}\n${table(rows, look.width)}`);
  }
  for (const id of approvals.tampered)
    parts.push(look.bad(fit(`! question ${id} was changed after it was asked`, look.width)));
  if (approvals.fault !== null)
    parts.push(look.bad(`! the questions cannot be read (${approvals.fault})`));
  if (approvals.questions.length > 0) {
    parts.push(look.strong(`Waits for you: ${approvals.questions.length}`));
    parts.push(
      ...approvals.questions.map((question, at) =>
        questionText(question, look, files[at], FIRST_LINES),
      ),
    );
  }
  parts.push(
    run.receipt === undefined ? openStateText({ ...run, is_lost }) : receiptText(run.receipt, look),
  );
  return parts.join("\n\n");
}
