/** What the first screen knows of an imagined project, for tests of its words and its picture. */
import type { Facts, KernelFacts } from "../../../src/tui/facts.ts";

const project = {
  ref: { project_id: "p", root: "/Users/example/έργο", display_name: "έργο" },
  base: "0".repeat(40),
  branch: "main",
  isGit: true,
  changed: ["a.txt"],
};
const model = { name: "local/qwen", isLocal: true, info: { contextWindow: 128_000 } };
export const quiet: KernelFacts = {
  version: "0.1.0",
  unsealed: null,
  isEvolving: false,
  isGrowing: false,
  questions: [],
  open: [],
  last: null,
  countingError: null,
  plugins: 0,
  lasting: {
    ...{ isRunning: false, jobs: 0, on: 0, next: null },
    channel: { isOn: false, hasPhone: null, isRunning: false },
  },
};
export const facts = (more: object = {}): Facts =>
  ({
    project,
    projectProblem: null,
    model,
    modelProblem: null,
    mode: "ask",
    scope: [],
    caps: { max_tokens: 1_000_000, max_turns: 60, max_wall_ms: 2_700_000, max_cost_usd: 1 },
    skills: 2,
    commands: 1,
    hooks: { approved: 1, all: 2 },
    persona: null,
    isBackground: false,
    demo: null,
    kernel: quiet,
    ...more,
  }) as unknown as Facts;
