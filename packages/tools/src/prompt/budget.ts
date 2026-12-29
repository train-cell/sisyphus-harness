/**
 * What the beginning of every request costs, and its limits (plan §7.2): system prompt and direct tools together at most
 * 2,500 tokens, the list of skills at most 1,500. The largest of all modes counts.
 */
import type { TaskContract } from "@harness/runtime";
import { ToolError } from "../errors.ts";
import { type EditFormat, lineNumbers } from "../files/edit-format.ts";
import type { KernelAccess } from "../kernel/access.ts";
import { ToolRegistry } from "../registry.ts";
import { RunTools } from "../run/run-tools.ts";
import { ALL_OFF } from "../settings.ts";
import { type Counter, estimated, type TokenCount } from "./estimate.ts";
import { deferredList, SKILL_TOKENS, type SkillLine, skillList } from "./lists.ts";
import { systemPrompt } from "./system.ts";

export const CORE_TOKENS = 2_500;

export interface BudgetLine {
  readonly name: string;
  readonly tokens: number;
}

export interface BudgetReport {
  readonly method: TokenCount["method"];
  /** The system prompt and each direct tool. */
  readonly core: readonly BudgetLine[];
  readonly coreTokens: number;
  readonly deferredTokens: number;
  readonly skillTokens: number;
  readonly skillsLeftOut: readonly string[];
  /** What is over its limit, or nothing. */
  readonly over: readonly string[];
}

const MODES = ["ask", "plan", "worktree", "accept_edits", "sandbox_eval"] as const;

/** Nothing here calls a tool, so nothing here needs a kernel. */
const noKernel = async (): Promise<never> => {
  throw new ToolError("ERR_TOOL_HOST", "there is no kernel while the prompt is measured", "none");
};
const NO_KERNEL: KernelAccess = {
  check: noKernel,
  named: noKernel,
  command: noKernel,
  useFiles: noKernel,
  blob: noKernel,
  status: noKernel,
  job: noKernel,
  jobs: noKernel,
  jobRead: noKernel,
  jobStop: noKernel,
  jobTold: noKernel,
};

export async function measure(
  skills: readonly SkillLine[],
  count: Counter = estimated,
  editFormat: EditFormat = lineNumbers,
): Promise<BudgetReport> {
  const contract = sample("accept_edits");
  const tools = new RunTools({
    contract,
    registry: new ToolRegistry(),
    editFormat,
    kernel: NO_KERNEL,
    record: { append: noKernel, dispatch: noKernel, settle: noKernel, withoutKeys: noKernel },
    settings: { ...ALL_OFF, codeMode: true, deferral: true },
    // With it `read` has more words about itself.
    documents: noKernel,
    pictures: noKernel,
  });
  const counts: TokenCount[] = [];
  const tokens = async (text: string): Promise<number> => {
    if (text === "") return 0;
    const found = await count(text);
    counts.push(found);
    return found.tokens;
  };
  const prompts: number[] = [];
  for (const mode of MODES) prompts.push(await tokens(systemPrompt({ contract: sample(mode) })));
  const core: BudgetLine[] = [{ name: "system prompt", tokens: Math.max(...prompts) }];
  for (const { name, description, parameters } of tools.tools) {
    core.push({
      name,
      tokens: await tokens(JSON.stringify({ name, description, input_schema: parameters })),
    });
  }
  const list = skillList(skills);
  const report = {
    method: counts.every((item) => item.method === "exact") ? "exact" : "estimated",
    core,
    coreTokens: core.reduce((sum, line) => sum + line.tokens, 0),
    deferredTokens: await tokens(deferredList(tools.shelf.deferred()).text),
    skillTokens: await tokens(list.text),
    skillsLeftOut: list.leftOut,
  } as const;
  tools.close();
  return { ...report, over: overIn(report) };
}

export function overIn(report: Omit<BudgetReport, "over">): string[] {
  const { coreTokens, skillTokens, skillsLeftOut } = report;
  return [
    ...(coreTokens > CORE_TOKENS
      ? [`system prompt and direct tools: ${coreTokens} of ${CORE_TOKENS} tokens`]
      : []),
    ...(skillTokens > SKILL_TOKENS
      ? [`list of skills: ${skillTokens} of ${SKILL_TOKENS} tokens`]
      : []),
    ...(skillsLeftOut.length > 0
      ? [`list of skills: ${skillsLeftOut.length} do not fit (${skillsLeftOut.join(", ")})`]
      : []),
  ];
}

function sample(mode: TaskContract["mode"]): TaskContract {
  return {
    run_id: "run",
    session_id: "session",
    project: { project_id: "project", root: "/", display_name: "Παράδειγμα" },
    base_revision: null,
    contract_revision: 1,
    goal: "-",
    acceptance_checks: [],
    mode,
    editable_scope: ["."],
    tool_classes: ["read", "search", "edit", "write", "shell", "code", "session"],
    privacy: { local_only: true, allowed_providers: [] },
    caps: {},
  };
}
