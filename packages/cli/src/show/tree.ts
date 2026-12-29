/** The places where a conversation forked or went back, as `sessions tree` and `/tree` show them (extras §2). */
import { BRAND } from "@harness/protocol";
import type { SessionTree } from "@harness/runtime";

/** A turn from which the conversation goes on in two or more ways: somebody forked it, or went back to this turn. */
export interface Place {
  readonly turn: number;
  readonly ways: number;
  /** A way that was left has a summary behind it: somebody went back and said what that way had been. */
  readonly summarized: boolean;
  /** The run that wrote the turn, to go on from it with `fork`. Null when no run wrote it. */
  readonly run_id: string | null;
}

/** Every entry that has two or more entries right after it, in the order in which the conversation was written. */
export function placesOf(tree: SessionTree): Place[] {
  return tree.nodes.flatMap((node) => {
    const next = tree.after(node.entry.entry_id);
    if (next.length < 2) return [];
    return [
      {
        turn: node.entry.turn_index,
        ways: next.length,
        summarized: next.some(({ entry }) => entry.role === "summary"),
        run_id: node.run_id,
      },
    ];
  });
}

/** One line for each place, with the way to go on from it. The text is English, as `sessions` is. `hasForks`: other lines say where it forked. */
export function placeLines(places: readonly Place[], hasForks = false): string[] {
  if (places.length === 0) {
    if (hasForks) return ["Inside this conversation nobody went back: it goes one way."];
    return ["No place where it forked or went back: the conversation goes one way."];
  }
  return places.map(({ turn, ways, summarized, run_id }) => {
    const back = summarized ? ", and the way that was left has a summary" : "";
    const onward =
      run_id === null
        ? "No run wrote this turn, so there is no way on from it yet."
        : `To go on from here: ${BRAND.command} fork ${run_id} --turn ${turn}`;
    return `turn ${turn}: ${ways} ways from here${back}. ${onward}`;
  });
}
