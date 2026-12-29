/** The receipt of a run in words (plan H1). What is not known is called unknown, never zero. */
import { isOpinion } from "@harness/orchestrator";
import { BRAND, type ContractTypes } from "@harness/protocol";
import type { NearLimit } from "@harness/runtime";
import { oneLine } from "@harness/tools/text";
import { shortId } from "../runs.ts";
import { isUndone } from "../undone.ts";
import { nextStep } from "./ended.ts";
import { count, duration, fit, hung, type Look } from "./look.ts";
import { nearText } from "./near.ts";

export type Receipt = ContractTypes["ResultReceipt"];
type Usage = ContractTypes["Usage"];

/** In the place of a success, where nobody answered a question and nothing was changed. */
export const UNDONE = "not done: a question had no answer";

export function receiptText(
  receipt: Receipt,
  look: Look,
  /** What the run has said about limits that came near. */
  near: readonly NearLimit[] = [],
): string {
  const { terminal_state: state, state_reason: reason } = receipt;
  const words = state.replaceAll("_", " ");
  const why = reason === undefined ? "" : `: ${reason.replaceAll("_", " ")}`;
  const time = Date.parse(receipt.finished_utc) - Date.parse(receipt.started_utc);
  const next = nextStep(reason, look.language);
  const lines = [
    isUndone({ state, state_reason: reason })
      ? look.warn(`? ${UNDONE}`)
      : state === "succeeded"
        ? look.good(`✓ ${words}`)
        : look.bad(`✗ ${words}${why}`),
    ...(next === null ? [] : [look.quiet(`  ${hung(next, look.width)}`)]),
    ...receipt.checks.map((check) => `  ${checkText(check, look)}`),
    ...wholeOutputOf(receipt).map((line) => look.quiet(fit(`    ${line}`, look.width))),
    ...receipt.outstanding_effects.map((effect) =>
      look.warn(fit(`  ! not known: ${effect.kind} ${effect.target}`, look.width)),
    ),
    look.quiet(`  ${hung(`${duration(time)} · ${usageText(receipt.usage)}`, look.width)}`),
    ...near.map((one) =>
      look.warn(`  ${hung(`! ${nearText(one, look.language ?? "en")}`, look.width - 2, "    ")}`),
    ),
  ];
  if (receipt.approvals.length > 0) {
    lines.push(look.quiet(`  ${count(receipt.approvals.length, "approval")} used`));
  }
  if (receipt.corrections.length > 0) {
    const heard = count(receipt.corrections.length, "message");
    lines.push(look.quiet(`  ${heard} of yours while it worked`));
  }
  if (receipt.rollback_available) {
    const back = `to take back what it changed: ${BRAND.command} rewind ${shortId(receipt)}`;
    lines.push(look.quiet(`  ${hung(back, look.width - 2)}`));
  }
  return lines.join("\n");
}

/** A receipt has the end of what a check has written, and what broke can stand above it. So the first check that failed gets the way to all of it. */
function wholeOutputOf({ run_id, checks }: Receipt): string[] {
  const failed = checks.find(({ outcome, evidence }) => outcome === "failed" && evidence);
  if (failed === undefined) return [];
  return [
    `all that it has written: ${BRAND.command} inspect ${shortId({ run_id })} --check ${failed.check_id}`,
  ];
}

interface CheckSaid {
  readonly check_id: string;
  readonly outcome: string;
  readonly detail: string;
}

const signOf = (outcome: string): string =>
  outcome === "passed" ? "✓" : outcome === "failed" ? "✗" : "?";

/** What is missing is read to its end, and so is an opinion, because the reason is all that it has. A command that has passed has one line. */
export function checkLine(
  { check_id, outcome, detail }: CheckSaid,
  width: number,
  before?: string,
): string {
  const line = `${signOf(outcome)} ${check_id}: ${detail}`;
  return outcome === "passed" && !isOpinion(check_id)
    ? fit(line, width)
    : hung(line, width, before);
}

function checkText(check: CheckSaid, look: Look): string {
  const paint = { "✓": look.good, "✗": look.bad }[signOf(check.outcome)] ?? look.warn;
  const text = checkLine(check, look.width - 2, "    ");
  return `${paint(text.slice(0, 1))}${text.slice(1)}`;
}

export function usageText(usage: Usage): string {
  const { input_uncached_tokens: fresh, input_cached_tokens: cached, output_tokens } = usage;
  const read = fresh === null ? null : fresh + (cached ?? 0);
  const tokens =
    read === null || output_tokens === null
      ? "tokens unknown"
      : `${count(read, "token")} read${cached ? ` (${count(cached, "token")} from the cache)` : ""}, ${count(output_tokens, "token")} written`;
  return `${tokens} · ${costText(usage)}`;
}

export function costText(usage: Usage): string {
  if (usage.cost_source === "local_unpriced") return "a model on this computer, no price";
  if (usage.cost_usd === null) return "cost unknown";
  const digits = usage.cost_usd > 0 && usage.cost_usd < 0.01 ? 4 : 2;
  const source =
    usage.cost_source === undefined
      ? ""
      : ` (${oneLine(usage.cost_source, 40).replaceAll("_", " ")})`;
  return `$${usage.cost_usd.toFixed(digits)}${source}`;
}
