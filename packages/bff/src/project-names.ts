/**
 * The names of projects for people. A project has its name in the contract of its runs. Its ID is made for the kernel out of its folder, so
 * as long as the server lives the same ID has the same name.
 */
import { basename } from "node:path";
import { read } from "./kernel.ts";
import type { Session } from "./sessions.ts";
import type { SessionList } from "./wire.ts";

type Conversation = SessionList["sessions"][number];

export class ProjectNames {
  readonly #known = new Map<string, string>();

  /** The name of a project of which this is a run. */
  async ofRun(session: Session, project_id: string, run_id: string): Promise<string> {
    const known = this.#known.get(project_id);
    if (known !== undefined) return known;
    const { contract } = await read(session.kernel, (kernel) => kernel.call("run.get", { run_id }));
    const name = contract.project.display_name;
    this.#known.set(project_id, name);
    return name;
  }

  /** The name of the project of a conversation. Before its first run only the folder has a name. Null: it belongs to no project. */
  async ofConversation(
    session: Session,
    { project_id, repo_root }: Pick<Conversation, "project_id" | "repo_root">,
  ): Promise<string | null> {
    if (project_id === null) return null;
    const known = this.#known.get(project_id);
    if (known !== undefined) return known;
    const { runs } = await read(session.kernel, (kernel) =>
      kernel.call("run.list", { project_id, limit: 1 }),
    );
    const [run] = runs;
    if (run !== undefined) return this.ofRun(session, project_id, run.run_id);
    return repo_root === null ? project_id : basename(repo_root);
  }
}
