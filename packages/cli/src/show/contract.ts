/** What a run may do, before it does anything (plan H1: all surfaces show the contract first). */
import type { ContractTypes } from "@harness/protocol";
import { visible } from "@harness/tools/text";
import { shortId } from "../runs.ts";
import { count, duration, type Look, wrapped } from "./look.ts";

type Contract = ContractTypes["TaskContract"];

const MODES: Readonly<Record<Contract["mode"], string>> = {
  ask: "ask: it asks before each change",
  plan: "plan: it reads and changes nothing",
  worktree: "worktree: it works in a branch and a folder of its own",
  accept_edits: "accept edits: it changes files in its scope without asking",
  sandbox_eval: "evaluation in a sandbox",
};

export function contractText(contract: Contract, look: Look): string {
  const { project, caps, privacy } = contract;
  const lines: (readonly [string, string])[] = [
    ["project", `${project.display_name} (${project.root})`],
    ["mode", MODES[contract.mode]],
    ["may change", scopeText(contract)],
    ["tools", contract.tool_classes.join(", ") || "none"],
    ["models", placeText(privacy)],
    ["limits", limitsText(caps)],
    ["done when", contract.acceptance_checks.map((check) => check.description).join("; ")],
  ];
  if (contract.base_revision !== null) lines.push(["commit", contract.base_revision.slice(0, 12)]);
  const goal = wrapped(visible(contract.goal), look.width).split("\n");
  const shown =
    goal.length > 12
      ? [...goal.slice(0, 12), look.quiet(`[${goal.length - 12} more lines]`)]
      : goal;
  const body = lines.map(([name, text]) => {
    const [first = "", ...rest] = wrapped(visible(text), look.width - 12).split("\n");
    return [
      `${look.quiet(name.padEnd(12))}${first}`,
      ...rest.map((line) => `            ${line}`),
    ].join("\n");
  });
  return [look.strong(shown.join("\n")), ...body].join("\n");
}

const scopeText = ({ editable_scope }: Contract): string =>
  editable_scope.map((one) => (one === "." ? "the whole project" : one)).join(", ") || "nothing";

const placeText = ({ local_only, allowed_providers }: Contract["privacy"]): string =>
  local_only ? "only on this computer" : allowed_providers.join(", ") || "none";

/** Which run it is, where it works and what it may do, for whoever sits there while it begins (plan H12: the first screen). */
export function beginText(contract: Contract, branch: string | null, look: Look): string {
  const { run_id, project, mode, caps, privacy } = contract;
  const parts = [
    `run ${shortId({ run_id })}`,
    `${project.display_name}${branch === null ? "" : ` on ${branch}`}`,
    MODES[mode],
    `may change ${scopeText(contract)}`,
    placeText(privacy),
    limitsText(caps),
  ];
  return look.quiet(wrapped(visible(`· ${parts.join(" · ")}`), look.width));
}

export function limitsText(caps: Contract["caps"]): string {
  const limits = [
    ...(caps.max_turns === undefined ? [] : [count(caps.max_turns, "turn")]),
    ...(caps.max_tokens === undefined ? [] : [count(caps.max_tokens, "token")]),
    ...(caps.max_cost_usd === undefined ? [] : [`$${caps.max_cost_usd}`]),
    ...(caps.max_wall_ms === undefined ? [] : [duration(caps.max_wall_ms)]),
  ];
  return limits.join(" · ") || "the usual ones";
}
