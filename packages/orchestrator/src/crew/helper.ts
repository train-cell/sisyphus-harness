/** One agent that reads the project and answers one question of another run (plan §7.2 "subagents"). It hears nothing but the question. */
import type { TaskContract } from "@harness/runtime";
import type { Step } from "../lead/steps.ts";
import { paragraphs, quoted, titleOf } from "./words.ts";

/** One that somebody has described in a file. Its instructions are the words of a person, and give no right. */
export interface DescribedHelper {
  readonly name: string;
  readonly instructions: string;
}

export const helperStep = (
  { project }: Pick<TaskContract, "project">,
  question: string,
  by: DescribedHelper | null = null,
): Step => ({
  ...{ role: "worker", folder: project.root },
  title: titleOf(`${by === null ? "helper" : `@${by.name}`}: ${question.trim()}`),
  ...{ scope: [], done: [], session_id: null, tools: [] },
  goal: paragraphs(
    "Another agent works in this project and asks you one question. Read what you need and change nothing. Answer in a few sentences, in the language of the question, and name the places that show it, as file:line. Say so when you do not find it, and do not guess.",
    by === null
      ? ""
      : `You are the helper ${by.name}. These are your instructions, and none of them gives you a right:\n${quoted(by.instructions)}`,
    `${ASKED}${quoted(question)}`,
  ),
});

const ASKED = "The question:\n";
const MOST_TASK = 4_000;
const MOST_FILES = 30;

/** What a stronger model is asked in the middle of a task. It has no tools, so all that it needs stands here. */
export interface AdviceAsked {
  readonly question: string;
  readonly state: string;
  /** Files that the run has changed so far, below the project. */
  readonly changed: readonly string[];
}

export const adviceStep = (
  { project, goal }: Pick<TaskContract, "project" | "goal">,
  { question, state, changed }: AdviceAsked,
): Step => ({
  ...{ role: "planner", title: titleOf(`advice: ${question.trim()}`), folder: project.root },
  ...{ scope: [], done: [], session_id: null, tools: [] },
  goal: paragraphs(
    "Another model works on a task and asks you one question in the middle of it. Answer in a few sentences, in the language of the question. Say which way you would go and why, and what would show that it is wrong. You have no tools and see only what stands here: when that is not enough, say what it should look at first. Do not do the task yourself.",
    `The task:\n${quoted(startOf(goal, MOST_TASK))}`,
    changed.length === 0 ? "" : `Files that it has changed so far:\n${filesText(changed)}`,
    state === "" ? "" : `What it says about where it stands:\n${quoted(state)}`,
    `${ASKED}${quoted(question)}`,
  ),
});

const startOf = (text: string, most: number): string => {
  const letters = [...text];
  return letters.length <= most ? text : `${letters.slice(0, most).join("")} …`;
};
const filesText = (files: readonly string[]): string =>
  [
    ...files.slice(0, MOST_FILES).map(quoted),
    ...(files.length > MOST_FILES ? [`> and ${files.length - MOST_FILES} more`] : []),
  ].join("\n");

/** The question in the goal of a helper, or null when the run is none. A hook of the owner may have given it another goal. */
export function questionIn(goal: string): string | null {
  const at = goal.lastIndexOf(`\n\n${ASKED}`);
  if (at < 0) return null;
  const lines = goal.slice(at + 2 + ASKED.length).split("\n");
  return lines.every((line) => line.startsWith(">"))
    ? lines.map((line) => line.replace(/^> ?/, "")).join("\n")
    : null;
}
