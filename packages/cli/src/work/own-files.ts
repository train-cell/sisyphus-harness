/**
 * What the person has written for the AI (plan §7.7): the instructions and the skills of the project, and those that they keep for every
 * project. The learner reads them before it proposes anything, and never writes there.
 */
import { join } from "node:path";
import { type ProjectSetup, readOwn, readProject, Source } from "@harness/importers";
import type { OwnFile } from "@harness/runtime";

export async function ownFiles(appHome: string, projectRoot: string): Promise<OwnFile[]> {
  return [
    ...(await textsOf(projectRoot, await readProject(projectRoot))),
    // A path below the project is clear as it is, and one outside of it is not.
    ...(await textsOf(appHome, await readOwn(appHome))).map(({ path, text }) => ({
      path: join(appHome, path),
      text,
    })),
  ];
}

/** Whole, with the header of a skill, so that the number of a line is the one that the person sees. */
async function textsOf(root: string, { instructions, skills }: ProjectSetup): Promise<OwnFile[]> {
  const source = new Source(root);
  const files: OwnFile[] = instructions.map(({ path, text }) => ({ path, text }));
  for (const { folder, isOnlyByName } of skills) {
    // One that only a person calls says nothing about the other tasks.
    const file = isOnlyByName ? null : await source.text(`${folder}/SKILL.md`);
    if (file !== null) files.push({ path: file.path, text: file.text });
  }
  return files;
}
