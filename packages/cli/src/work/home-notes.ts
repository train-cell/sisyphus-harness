/**
 * What a task says about the home before it begins, once for the person (H12): something there does not count or is gone, and the task goes on
 * without it. A task of one agent says it for itself (`assemble.ts`), and one that several agents share by the run that leads it (`team/lead.ts`).
 */
import type { KernelClient } from "@harness/protocol";
import type { Language } from "../history/language.ts";
import { missingInTask, missingParts } from "../parts/missing.ts";
import { codeFileProblem, codeFileWhyText, codeFileWords } from "./code-file.ts";

export async function tellOfHome(
  system: Pick<KernelClient, "call">,
  about: {
    readonly appHome: string;
    /** The parts of the home do not count in this task: it is a trial, or everything is off. */
    readonly hasOwnParts: boolean;
    readonly language: Language | undefined;
    readonly note: (text: string) => void;
  },
): Promise<void> {
  const { appHome, hasOwnParts, note } = about;
  const language = about.language ?? "en";
  const problem = await codeFileProblem(appHome);
  if (problem !== null) note(codeFileWords[language](codeFileWhyText(problem.why)));
  if (hasOwnParts) return;
  // intentionally ignored: the task does not wait for this, and `doctor` says what cannot be asked
  const missing = await missingParts(system, appHome).catch(() => []);
  if (missing.length > 0) note(missingInTask(missing, language));
}
