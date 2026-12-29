/** Everything that a project says to an agent, read in place (plan §7.7). No file is changed and nothing is started. */
import type { Place } from "@harness/tools";
import { commandsOf, type FoundCommand } from "./commands.ts";
import { type Instruction, instructionsIn } from "./instructions.ts";
import { type FoundServer, serversOf } from "./servers.ts";
import { type FoundSkill, skillsOf } from "./skills.ts";
import { type Note, Source } from "./source.ts";

export interface ProjectSetup {
  readonly instructions: readonly Instruction[];
  readonly skills: readonly FoundSkill[];
  readonly commands: readonly FoundCommand[];
  readonly servers: readonly FoundServer[];
  /** The names of servers that stand there and were left out, because something in their entry is wrong. Only of the file of the person. */
  readonly unread?: readonly string[];
  /** What was left out or changed, and why. For the person. */
  readonly notes: readonly Note[];
}

export async function readProject(
  root: string,
  options: { readonly mayRead?: (place: Place) => Promise<boolean> } = {},
): Promise<ProjectSetup> {
  const source = new Source(root, options);
  const instructions = await instructionsIn(source);
  const skills = await skillsOf(source);
  const commands = await commandsOf(source);
  const servers = await serversOf(source, undefined, {
    CLAUDE_PROJECT_DIR: root,
    workspaceFolder: root,
  });
  return { instructions, skills, commands, servers, notes: source.notes };
}
