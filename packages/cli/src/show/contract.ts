/** What a run may do, before it does anything (plan H1: all surfaces show the contract first). */
import type { ContractTypes } from "@harness/protocol";
import { visible } from "@harness/tools/text";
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
    [
      "may change",
      contract.editable_scope.map((one) => (one === "." ? "the whole project" : one)).join(", ") ||
        "nothing",
    ],
    ["tools", contract.tool_classes.join(", ") || "none"],
    [
      "models",
      privacy.local_only ? "only on this computer" : privacy.allowed_providers.join(", ") || "none",
    ],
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

export function limitsText(caps: Contract["caps"]): string {
  const limits = [
    ...(caps.max_turns === undefined ? [] : [count(caps.max_turns, "turn")]),
    ...(caps.max_tokens === undefined ? [] : [count(caps.max_tokens, "token")]),
    ...(caps.max_cost_usd === undefined ? [] : [`$${caps.max_cost_usd}`]),
    ...(caps.max_wall_ms === undefined ? [] : [duration(caps.max_wall_ms)]),
  ];
  return limits.join(" · ") || "the usual ones";
}
