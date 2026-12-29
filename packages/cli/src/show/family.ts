/**
 * The conversations that `fork` has made out of each other (extras §2). A fork is a conversation of its own, so its tree and the one that it came
 * from each go one way, and only the ledger knows that they belong together.
 */
import { BRAND, type KernelClient, type MethodResults } from "@harness/protocol";
import { ASIDE } from "@harness/runtime";
import type { Names } from "../names.ts";
import { fit } from "./look.ts";

type Session = MethodResults["ledger.session_get"];

/** One of them. They stand in the order of a tree: each one right below the one that it began from, the oldest fork first. */
export interface Kin {
  readonly session_id: string;
  readonly parent_session_id: string | null;
  /** The last turn that it has taken over from the one above it. */
  readonly forked_from_turn: number | null;
}

export interface Family {
  /** Empty when nobody has forked this conversation, and it is no fork. */
  readonly kin: readonly Kin[];
  /** There are more conversations than were looked at, so an older fork can be missing. */
  readonly is_partial: boolean;
}

const MOST_LISTED = 500;

export async function familyOf(
  system: Pick<KernelClient, "call">,
  session_id: string,
): Promise<Family> {
  const { sessions } = await system.call("ledger.session_list", { limit: MOST_LISTED });
  const known = new Map(sessions.map((one) => [one.session_id, one]));
  const read = async (id: string): Promise<Session> => {
    const one = known.get(id) ?? (await system.call("ledger.session_get", { session_id: id }));
    known.set(id, one);
    return one;
  };
  let first = await read(session_id);
  while (first.parent_session_id !== null) first = await read(first.parent_session_id);
  // A question beside a task (`/aside`) is a fork as well, and it is in no list.
  const talks = [...known.values()].filter((one) => !one.session_id.startsWith(ASIDE));
  const below = Map.groupBy(talks, (one) => one.parent_session_id);
  const withForks = ({ session_id, parent_session_id, forked_from_turn }: Session): Kin[] => [
    { session_id, parent_session_id, forked_from_turn },
    ...(below.get(session_id) ?? [])
      .toSorted((one, other) => one.created_at.localeCompare(other.created_at))
      .flatMap(withForks),
  ];
  const kin = withForks(first);
  return { kin: kin.length > 1 ? kin : [], is_partial: sessions.length === MOST_LISTED };
}

/** One line for each, as deep as it stands in the tree. The text is English, as `sessions` is. Without a `width` whoever shows a line breaks it. */
export function familyLines(
  { kin, is_partial }: Family,
  { here, names, width = Number.POSITIVE_INFINITY }: { here: string; names: Names; width?: number },
): string[] {
  if (kin.length === 0) return [];
  const deep = new Map<string | null, number>();
  const lines = kin.map(({ session_id, parent_session_id, forked_from_turn }) => {
    const depth = (deep.get(parent_session_id) ?? -1) + 1;
    deep.set(session_id, depth);
    const from = forked_from_turn === null ? "" : `after turn ${forked_from_turn}: `;
    const name = names.get(session_id);
    const called = name === undefined ? "" : ` "${name}"`;
    const mark = session_id === here ? " (this one)" : "";
    const edge = depth === 0 ? "  " : `${"  ".repeat(depth)}└ `;
    return `${edge}${fit(`${from}${session_id.slice(0, 20)}${called}${mark}`, width - edge.length)}`;
  });
  return [
    "Forks, each below the conversation from which it began:",
    ...lines,
    ...(is_partial ? [`Only the ${MOST_LISTED} newest conversations were looked at.`] : []),
    `Go on in one of them: ${BRAND.command} run --session ID "WORDS"`,
  ];
}
