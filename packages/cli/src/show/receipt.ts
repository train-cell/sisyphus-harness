/** The receipt of a run in words (plan H1). What is not known is called unknown, never zero. */
import type { ContractTypes } from "@harness/protocol";
import { oneLine } from "@harness/tools/text";
import { count, duration, fit, type Look } from "./look.ts";

export type Receipt = ContractTypes["ResultReceipt"];
type Usage = ContractTypes["Usage"];

export function receiptText(receipt: Receipt, look: Look): string {
  const { terminal_state: state, state_reason: reason } = receipt;
  const words = state.replaceAll("_", " ");
  const why = reason === undefined ? "" : `: ${reason.replaceAll("_", " ")}`;
  const time = Date.parse(receipt.finished_utc) - Date.parse(receipt.started_utc);
  const lines = [
    state === "succeeded" ? look.good(`✓ ${words}`) : look.bad(`✗ ${words}${why}`),
    ...receipt.checks.map((check) => `  ${checkText(check, look)}`),
    ...receipt.outstanding_effects.map((effect) =>
      look.warn(fit(`  ! not known: ${effect.kind} ${effect.target}`, look.width)),
    ),
    look.quiet(`  ${duration(time)} · ${usageText(receipt.usage)}`),
  ];
  if (receipt.approvals.length > 0) {
    lines.push(look.quiet(`  ${count(receipt.approvals.length, "approval")} used`));
  }
  return lines.join("\n");
}

function checkText(check: Receipt["checks"][number], look: Look): string {
  const line = fit(`${check.check_id}: ${check.detail}`, look.width - 4);
  if (check.outcome === "passed") return `${look.good("✓")} ${line}`;
  return check.outcome === "failed" ? `${look.bad("✗")} ${line}` : `${look.warn("?")} ${line}`;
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
