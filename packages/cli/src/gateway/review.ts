/**
 * The changes of the harness, read from the kernel for the WhatsApp channel (plan §13 function 3, R3): the ones that wait for the owner, their
 * lines, and the one that goes back. The channel does not import this program: the port is given to it. Every read is the kernel's; nothing
 * here decides a change.
 */
import { type AnyChange, isDamaged, standingOf } from "@harness/bff/wire";
import type {
  ChangeFacts,
  DiffView,
  MovedChange,
  MovedStatus,
  NamedChange,
  ReviewPort,
  Ring,
  UndoView,
} from "@harness/gateways/whatsapp";
import { isPrivateFile } from "@harness/importers";
import {
  type KernelClient,
  KernelError,
  type Proposal,
  type ProposalPage,
} from "@harness/protocol";
import { oneLine } from "@harness/tools/text";
import { idOf, shortChange } from "../history/about.ts";
import { allChanges, whatReads } from "../history/changes.ts";
import type { Language } from "../history/language.ts";
import { filesOfChange } from "../history/lines.ts";
import { wordsIn } from "../history/words.ts";

const PAGE = 100;

/** The statuses of a change that has moved: being tried, in use, or taken back (the digest reads these). */
const MOVED: readonly MovedStatus[] = ["evaluating", "shadow", "canary", "promoted", "rolled_back"];

interface GateDecision {
  readonly decides: "automatic" | "owner" | "owner_merge";
  readonly checks: readonly { readonly check: string; readonly state: string }[];
}

/** Every proposal of the kernel with this status, or of one artifact, page by page. */
async function everyProposal(
  system: KernelClient,
  filter: {
    readonly status?: "awaiting_approval" | MovedStatus;
    readonly artifact_id?: string;
  },
): Promise<Proposal[]> {
  const found: Proposal[] = [];
  let cursor: string | null = null;
  do {
    const page = (await system.call("promotion.candidates", {
      limit: PAGE,
      cursor,
      ...filter,
    })) as unknown as ProposalPage;
    found.push(...page.items);
    cursor = page.next_cursor;
  } while (cursor !== null);
  return found;
}

/**
 * Every line that a person reads, with the sign of each one, or the reason why they are not all of them. A yes of the phone stands on these
 * lines, so what they cannot say goes to the computer: a private file, one without lines or with only some of them, and a file that begins or
 * stops being a program.
 */
async function linesOf(
  system: KernelClient,
  appHome: string,
  proposal: Proposal,
): Promise<DiffView> {
  const {
    candidate_id,
    artifact_id,
    candidate_sha256,
    baseline_sha256 = null,
  } = proposal.candidate;
  const files = await whatReads(filesOfChange(system, appHome, proposal));
  if (files === null) return { kind: "not_shown", why: "not_text" };
  if (files.some((file) => isPrivateFile(file.path))) return { kind: "not_shown", why: "secret" };
  if (files.some((file) => file.why !== null || file.lines.length === 0))
    return { kind: "not_shown", why: "not_text" };
  const programsOf = async (sha256: string | null): Promise<string> => {
    if (sha256 === null) return "";
    const manifest = await system.call("store.get_manifest", { artifact_id, sha256 });
    const programs = manifest.files.filter((file) => file.executable).map((file) => file.path);
    return JSON.stringify(programs.sort());
  };
  const [before, after] = [await programsOf(baseline_sha256), await programsOf(candidate_sha256)];
  if (before !== after && !(before === "" && after === "[]"))
    return { kind: "not_shown", why: "program" };
  const lines = files.flatMap((file) => [
    `${file.path} (${file.how}, +${file.added} -${file.removed})`,
    ...file.lines.map((line) => `${line.sign}${line.text}`),
  ]);
  return { kind: "lines", version: { candidate_id, candidate_sha256, baseline_sha256 }, lines };
}

/** What the change is about, as the terminal says it. */
const kindIn = (language: Language, { artifact_type }: Proposal["candidate"]): string =>
  wordsIn(language).kinds[artifact_type] ?? artifact_type.replaceAll("_", " ");

/** What a phone may take back: what somebody has let in. The kernel has the same rule for a device, and for the rings below. */
const LET_IN: ReadonlySet<string> = new Set(["approved", "shadow", "canary", "promoted"]);
const OVER: ReadonlySet<string> = new Set(["rejected", "rolled_back", "undecided"]);
/** The letters of an ID that are enough to find it. */
const SHORTEST = 4;
/** What a change does is said in one line of a chat. */
const MOST_WORDS = 200;

const namedOf = (one: AnyChange): NamedChange => ({
  candidate_id: idOf(one),
  short: shortChange(idOf(one)),
  what: isDamaged(one) ? one.artifact_id : oneLine(one.contract.change, MOST_WORDS),
});

/** The change that a name means: one ID, the beginning of one, or the newest one that is let in of the part with this name. */
async function changeNamed(
  system: KernelClient,
  typed: string,
): Promise<AnyChange | "none" | "many"> {
  const like: AnyChange[] = [];
  let ofPart: AnyChange | undefined;
  for await (const one of allChanges(system)) {
    const id = idOf(one);
    if (id === typed) return one;
    if (typed.length >= SHORTEST && (id.startsWith(typed) || shortChange(id).startsWith(typed)))
      like.push(one);
    const part = isDamaged(one) ? one.artifact_id : one.candidate.artifact_id;
    if (part === typed && LET_IN.has(standingOf(one))) ofPart ??= one;
  }
  if (ofPart !== undefined) return ofPart;
  return like.length > 1 ? "many" : (like[0] ?? "none");
}

async function undoViewOf(system: KernelClient, typed: string): Promise<UndoView> {
  const found = await changeNamed(system, typed);
  if (typeof found === "string") return { kind: found };
  const change = namedOf(found);
  const { status, later } = await system.call("promotion.rollout", {
    candidate_id: change.candidate_id,
  });
  if (OVER.has(status)) return { kind: "over", change };
  if (status === "awaiting_approval") return { kind: "waits", change };
  // Nobody can say what a damaged one does, and the kernel lets no phone take back one of the core or one that is still being tried.
  if (isDamaged(found) || !LET_IN.has(status)) return { kind: "at_computer", change };
  const { candidate } = found;
  if (candidate.trust_ring !== "ring_2a" && candidate.trust_ring !== "ring_2b")
    return { kind: "at_computer", change };
  const names = new Map<string, NamedChange>();
  if (later.length > 0)
    for await (const one of allChanges(system)) names.set(idOf(one), namedOf(one));
  return {
    kind: "goes_back",
    change,
    ring: candidate.trust_ring,
    part: candidate.artifact_id,
    part_kind: { en: kindIn("en", candidate), el: kindIn("el", candidate) },
    later: later.map(
      (id) => names.get(id) ?? { candidate_id: id, short: shortChange(id), what: id },
    ),
  };
}

export function reviewPort(system: KernelClient, appHome: string): ReviewPort {
  const factsOf = async (proposal: Proposal): Promise<ChangeFacts> => {
    const { candidate } = proposal;
    const { candidate_id } = candidate;
    // A word of the gate that nobody can read holds up no other change. The kernel refuses this one when the owner is asked about it.
    const decision = (await whatReads(
      system.call("promotion.decision", { candidate_id }),
    )) as GateDecision | null;
    const regression = decision?.checks.find((check) => check.check === "regression")?.state;
    return {
      candidate_id: candidate.candidate_id,
      artifact_id: candidate.artifact_id,
      ring: candidate.trust_ring as Ring,
      kind: { en: kindIn("en", candidate), el: kindIn("el", candidate) },
      // The label of the change is its artifact: the summary of the kernel is free text of its own shape.
      summary: candidate.artifact_id,
      status: candidate.status,
      candidate_sha256: candidate.candidate_sha256,
      baseline_sha256: candidate.baseline_sha256 ?? null,
      decides: decision?.decides ?? null,
      regression: (regression as ChangeFacts["regression"]) ?? null,
      critic: candidate.critic_verdict ?? null,
      trial_cost_usd: proposal.economics.trial_cost_usd ?? null,
      saving_30d_usd: proposal.economics.measured_saving_30d_usd ?? null,
    };
  };
  const proposalOf = async (candidate_id: string): Promise<Proposal | null> => {
    let artifact_id: string;
    try {
      const story = (await system.call("promotion.rollout", { candidate_id })) as unknown as {
        artifact_id: string;
      };
      artifact_id = story.artifact_id;
    } catch (error) {
      if (error instanceof KernelError && error.code === "ERR_NOT_FOUND") return null;
      throw error;
    }
    const all = await everyProposal(system, { artifact_id });
    const found = all.find((proposal) => proposal.candidate.candidate_id === candidate_id);
    // The kernel knows it and cannot read it. Nobody may take that for a change that is over.
    if (found === undefined)
      throw new KernelError({
        ...{ code: "ERR_LEDGER_CORRUPT", outcome: "answered" },
        message: `the record of ${candidate_id} is damaged`,
      });
    return found;
  };
  return {
    async waiting() {
      const proposals = await everyProposal(system, { status: "awaiting_approval" });
      return Promise.all(proposals.map(factsOf));
    },
    async present(candidate_id) {
      const proposal = await proposalOf(candidate_id);
      return proposal === null ? null : factsOf(proposal);
    },
    async diff(candidate_id) {
      const proposal = await proposalOf(candidate_id);
      if (proposal === null) return { kind: "not_shown", why: "not_text" };
      return linesOf(system, appHome, proposal);
    },
    undoable: (typed) => undoViewOf(system, typed),
    async moved() {
      const found: MovedChange[] = [];
      for (const status of MOVED) {
        for (const proposal of await everyProposal(system, { status })) {
          const facts = await factsOf(proposal);
          const reason =
            status === "rolled_back"
              ? ((
                  (await system.call("promotion.rollout", {
                    candidate_id: facts.candidate_id,
                  })) as unknown as { reason: string | null }
                ).reason ?? null)
              : null;
          found.push({
            candidate_id: facts.candidate_id,
            ring: facts.ring,
            kind: facts.kind,
            summary: facts.summary,
            status,
            decides: facts.decides,
            updated_ms: Date.parse(proposal.candidate.updated_at),
            reason,
          });
        }
      }
      return found;
    },
  };
}
