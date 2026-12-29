/** The list of the conversations that an editor can open again: those that an editor began in this project, and nobody else's. */
import { stat } from "node:fs/promises";
import { join } from "node:path";
import { type AcpOptions, INVALID_PARAMS, type Listed } from "@harness/acp";
import { RequestError } from "@harness/acp/protocol";
import type { KernelClient } from "@harness/protocol";
import { isNoTask } from "../runs.ts";
import { scopeOf } from "../work/scope.ts";

/** So many at once. */
const PAGE = 50;
/** The most that the kernel names at once, of every surface together. An older conversation opens for an editor that knows its ID. */
const MOST = 500;

export async function listed(
  system: KernelClient,
  { project_id, root }: { readonly project_id: string; readonly root: string },
  { folder, cursor }: Parameters<AcpOptions["list"]>[0],
  /** Those that the person has taken out of every list (`sessions archive`). */
  out: ReadonlySet<string>,
): ReturnType<AcpOptions["list"]> {
  const { sessions } = await system.call("ledger.session_list", { project_id, limit: MOST });
  const own = sessions.filter(
    ({ surface, repo_root, status, session_id }) =>
      surface === "acp" && repo_root === root && status !== "archived" && !out.has(session_id),
  );
  const after = own.findIndex(({ session_id }) => session_id === cursor);
  if (cursor !== null && after < 0)
    throw new RequestError(INVALID_PARAMS, "the list has changed. Ask for its beginning again");
  const conversations: Listed[] = [];
  for (const { session_id: sessionId } of own.slice(after + 1)) {
    const found = await wordsOf(system, sessionId, root);
    if (found === null || (folder !== null && folder !== found.folder)) continue;
    conversations.push({ sessionId, ...found });
    if (conversations.length === PAGE && sessionId !== own.at(-1)?.session_id)
      return { conversations, next: sessionId };
  }
  return { conversations, next: null };
}

/**
 * The first words of the person, the folder, and when it worked last, which the session itself does not know. Null when nothing was ever asked
 * in it. In a conversation of more than 500 tasks the first words are those of the oldest one that the kernel names at once.
 */
async function wordsOf(
  system: KernelClient,
  session_id: string,
  root: string,
): Promise<Omit<Listed, "sessionId"> | null> {
  const page = await system.call("run.list", { session_id, limit: MOST });
  const runs = page.runs.filter((one) => !isNoTask(one));
  const [last, first] = [runs[0], runs.at(-1)];
  if (last === undefined || first === undefined) return null;
  const { contract } = await system.call("run.get", { run_id: last.run_id });
  const [place = ".", ...more] = await scopeOf(system, session_id, contract);
  const below = join(root, place).normalize("NFC");
  // intentionally ignored: the folder is gone, and the conversation opens in the project
  const isThere = more.length === 0 && (await stat(below).catch(() => null))?.isDirectory();
  return { title: first.goal, folder: isThere ? below : root, changedAt: last.updated_at };
}
