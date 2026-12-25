/**
 * The changes of the harness that wait for a person (plan §7.4, §10.1), and the yes to one of them. Both are as in the terminal: a
 * correction that the person has taught waits from the beginning, and a yes puts it into use at once.
 */
import type { MethodParams, Proposal, ProposalPage, UnreadableProposal } from "@harness/protocol";
import { read } from "./kernel.ts";
import type { Session } from "./sessions.ts";
import { type AnyChange, type ChangeStatus, isDamaged, isLesson, standingOf } from "./wire.ts";

const PAGE = 100;
/** More changes in one state than anybody reads through. */
const MOST = 2_000;
/** In these states of the kernel a change can wait for a person: its own state for that, and the two in which a correction is. */
const STATES: readonly ChangeStatus[] = ["awaiting_approval", "staged", "evaluating"];

export type Asked = Omit<MethodParams["promotion.candidates"], "limit" | "cursor">;

/** The changes that the kernel has for a question, the newest first, a page at a time. */
async function* changesOf(session: Session, asked: Asked) {
  let cursor: string | null = null;
  do {
    const wish = { ...asked, limit: PAGE, cursor };
    const page: ProposalPage = await read(session.kernel, (kernel) =>
      kernel.call("promotion.candidates", wish),
    );
    yield page;
    cursor = page.next_cursor;
  } while (cursor !== null);
}

const idOf = (one: AnyChange): string =>
  isDamaged(one) ? one.candidate_id : one.candidate.candidate_id;

/**
 * Everything that waits for the person, the newest first. It comes from several lists of the kernel, so there is no cursor for it, and the
 * answer says when something was left out.
 */
export async function waitingChanges(session: Session, asked: Asked, limit: number) {
  // By its ID: a change can go from one state to the next one while the lists are read.
  const items = new Map<string, Proposal>();
  const unreadable = new Map<string, UnreadableProposal>();
  let isCut = false;
  for (const status of STATES) {
    let seen = 0;
    for await (const page of changesOf(session, { ...asked, status })) {
      for (const one of page.items)
        if (standingOf(one) === "awaiting_approval") items.set(idOf(one), one);
      for (const one of page.unreadable)
        if (standingOf(one) === "awaiting_approval") unreadable.set(idOf(one), one);
      seen += page.items.length + page.unreadable.length;
      isCut ||= seen >= MOST && page.next_cursor !== null;
      if (seen >= MOST) break;
    }
  }
  const timeOf = ({ candidate }: Proposal) => Date.parse(candidate.created_at);
  const newest = [...items.values()].sort((a, b) => timeOf(b) - timeOf(a));
  return {
    items: newest.slice(0, limit),
    unreadable: [...unreadable.values()],
    next_cursor: null,
    has_more: isCut || newest.length > limit,
  };
}

/** The states that a change does not leave any more. The kernel says no to a yes for them. */
const ENDED: readonly ChangeStatus[] = ["rejected", "undecided", "rolled_back"];

/**
 * What a yes to this change asks of the kernel. The digest that the person has read goes along in both cases, and the kernel refuses
 * another version. The change is looked for in every state, so a command that is sent again finds it after its yes as well.
 */
export async function yesTo(session: Session, candidate_id: string, sha256: string) {
  for await (const page of changesOf(session, {})) {
    const found = page.items.find((one) => idOf(one) === candidate_id);
    if (found === undefined) {
      if (page.unreadable.some((one) => idOf(one) === candidate_id)) break;
      continue;
    }
    const { artifact_id, candidate_sha256, status } = found.candidate;
    // `store.approve_and_promote` finds the change by its version, so the version has to be the one of this change.
    if (isLesson(found) && candidate_sha256 === sha256 && !ENDED.includes(status))
      return {
        method: "store.approve_and_promote" as const,
        params: { artifact_id, sha256 },
      };
    break;
  }
  return {
    method: "promotion.approve" as const,
    params: { candidate_id, candidate_sha256: sha256 },
  };
}
