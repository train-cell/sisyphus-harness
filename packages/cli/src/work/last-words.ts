/** The last words of a run that has ended in another program, from the record of the kernel. */
import type { ContractTypes, KernelClient } from "@harness/protocol";
import { SessionTrees } from "@harness/runtime";

type Run = ContractTypes["Run"];

/** Empty when the model has said nothing. */
export async function lastWords(
  system: Pick<KernelClient, "call">,
  { run_id, session_id }: Pick<Run, "run_id" | "session_id">,
): Promise<string> {
  const trees = new SessionTrees(system);
  const tree = await trees.read(session_id);
  const last = tree.nodes.findLast((node) => node.run_id === run_id);
  if (last === undefined) return "";
  const { messages } = await trees.goTo(tree, last.entry.entry_id);
  const said = messages.findLast(({ role }) => role === "assistant");
  if (said?.role !== "assistant") return "";
  return said.content.flatMap((part) => (part.type === "text" ? [part.text] : [])).join("");
}
