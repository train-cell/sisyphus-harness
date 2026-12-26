/** One agent that reads the project and answers one question of another run (plan §7.2 "subagents"). It hears nothing but the question. */
import type { TaskContract } from "@harness/runtime";
import type { Step } from "../lead/steps.ts";
import { paragraphs, quoted, titleOf } from "./words.ts";

export const helperStep = ({ project }: Pick<TaskContract, "project">, question: string): Step => ({
  ...{ role: "worker", title: titleOf(`helper: ${question.trim()}`), folder: project.root },
  ...{ scope: [], done: [], session_id: null, tools: [] },
  goal: paragraphs(
    "Another agent works in this project and asks you one question. Read what you need and change nothing. Answer in a few sentences, in the language of the question, and name the places that show it, as file:line. Say so when you do not find it, and do not guess.",
    `The question:\n${quoted(question)}`,
  ),
});
