/** The `promotion.*` methods: what the self-upgrade engine wants to change, and why something was rejected (plan §10.1, H10). */
import type { ContractTypes } from "../../contracts.generated.ts";
import { contract, int, list, nullable, object, optional, str } from "../checks.ts";
import type { Page } from "./page.ts";
import { OWNER_SYSTEM, type Specs, SYSTEM } from "./shape.ts";

/** One exact model that wrote a part of a change. */
export interface ChangeAuthor {
  readonly provider_id: string;
  readonly model_id: string;
  readonly version: string;
  readonly quantization?: string | null;
}

export interface ProposeRequest {
  /** The trial that the limits have admitted for this case and this artifact. */
  readonly trial_id: string;
  readonly cluster_id: string;
  readonly artifact_id: string;
  /** The staged version that the change makes. */
  readonly sha256: string;
  /** The live version that it starts from. Null for a new part. */
  readonly baseline_sha256: string | null;
  /** Empty when no model wrote any of it. */
  readonly authors: readonly ChangeAuthor[];
  readonly contract: ContractTypes["ChangeContract"];
  readonly economics: ContractTypes["EvolutionEconomics"];
}

export interface Proposal {
  readonly candidate: ContractTypes["EvolutionCandidate"];
  readonly contract: ContractTypes["ChangeContract"];
  readonly economics: ContractTypes["EvolutionEconomics"];
  readonly trial_id: string;
  /** The digest of the new content as a person reads it, by which the same change is known again. */
  readonly change_key: string;
  readonly authors: ChangeAuthor[];
  /** Why it was rejected. */
  readonly reason: string | null;
}

/** A proposal whose rows cannot be read. It can only be rejected. */
export interface UnreadableProposal {
  readonly candidate_id: string;
  readonly artifact_id: string;
  readonly cluster_id: string;
  readonly candidate_sha256: string;
  /** While it is open, no other change of the artifact is taken. */
  readonly status: string;
  readonly problem: string;
}

/** Every proposal of a page is in one of the two lists. A page can end before its limit, and the cursor goes on. */
export interface ProposalPage extends Page<Proposal> {
  readonly unreadable: UnreadableProposal[];
}

export interface CandidatesRequest {
  readonly limit: number;
  readonly cursor?: string | null;
  readonly artifact_id?: string | null;
  readonly cluster_id?: string | null;
  readonly status?: ContractTypes["CandidateStatus"] | null;
}

export interface CandidateRejection {
  readonly candidate_id: string;
  readonly reason: string;
}

/** A candidate that has ended for good. */
export interface EndedCandidate {
  readonly candidate_id: string;
  readonly status: ContractTypes["CandidateStatus"];
  readonly reason: string;
}

export interface PromotionMethods {
  "promotion.propose": { params: ProposeRequest; result: Proposal };
  "promotion.candidates": { params: CandidatesRequest; result: ProposalPage };
  "promotion.reject": { params: CandidateRejection; result: EndedCandidate };
}

const author = object<ChangeAuthor>({
  provider_id: str,
  model_id: str,
  version: str,
  quantization: optional(nullable(str)),
});

const proposal = object<Proposal>({
  candidate: contract("EvolutionCandidate"),
  contract: contract("ChangeContract"),
  economics: contract("EvolutionEconomics"),
  trial_id: str,
  change_key: str,
  authors: list(author),
  reason: nullable(str),
});

export const promotionSpecs: Specs<PromotionMethods> = {
  "promotion.propose": {
    principals: SYSTEM,
    writes: true,
    repeat: "command_id",
    types: { params: "ProposeRequest", result: "Proposal" },
    params: object<ProposeRequest>({
      trial_id: str,
      cluster_id: str,
      artifact_id: str,
      sha256: str,
      baseline_sha256: nullable(str),
      authors: list(author),
      contract: contract("ChangeContract"),
      economics: contract("EvolutionEconomics"),
    }),
    result: proposal,
  },
  "promotion.candidates": {
    principals: OWNER_SYSTEM,
    writes: false,
    repeat: "none",
    types: { params: "CandidatesRequest", result: "ProposalPage" },
    params: object<CandidatesRequest>({
      limit: int,
      cursor: optional(nullable(str)),
      artifact_id: optional(nullable(str)),
      cluster_id: optional(nullable(str)),
      status: optional(nullable(contract("CandidateStatus"))),
    }),
    result: object<ProposalPage>({
      items: list(proposal),
      unreadable: list(
        object<UnreadableProposal>({
          candidate_id: str,
          artifact_id: str,
          cluster_id: str,
          candidate_sha256: str,
          status: str,
          problem: str,
        }),
      ),
      next_cursor: nullable(str),
    }),
  },
  "promotion.reject": {
    principals: OWNER_SYSTEM,
    writes: true,
    repeat: "command_id",
    types: { params: "CandidateRejection", result: "EndedCandidate" },
    params: object<CandidateRejection>({ candidate_id: str, reason: str }),
    result: object<EndedCandidate>({
      candidate_id: str,
      status: contract("CandidateStatus"),
      reason: str,
    }),
  },
};
