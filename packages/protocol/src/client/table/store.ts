/**
 * The `store.*` methods: the blobs (store.rs) and the artifacts and organs (artifacts.rs). An artifact ID is the
 * contract `Id`, the same rule as the store's `is_id`. A digest is the contract `Sha256`.
 */
import type { ContractTypes } from "../../contracts.generated.ts";
import {
  bool,
  contract,
  int,
  list,
  literal,
  nullable,
  object,
  oneOf,
  optional,
  str,
} from "../checks.ts";
import { type RolloutStory, rolloutStory } from "./rollout.ts";
import { OWNER, OWNER_SYSTEM, type Specs, SYSTEM } from "./shape.ts";

type ArtifactManifest = ContractTypes["ArtifactManifest"];
type RollbackReceipt = ContractTypes["RollbackReceipt"];
export type RetentionClass = "temporary" | "session" | "evidence" | "permanent";

/** The limit and cursor of a page. A list without a limit holds 50 records. */
export interface Listing {
  readonly limit?: number;
  readonly cursor?: string | null;
}

export interface StoreMethods {
  "store.put_blob": {
    params: { project_id: string; retention_class: RetentionClass; data_hex: string };
    result: { sha256: string; bytes: number; project_id: string; retention_class: RetentionClass };
  };
  "store.get_blob": {
    /** `redacted`: each byte of a stored secret is a `*`, and every other byte stays at its place. */
    params: {
      sha256: string;
      project_id: string;
      offset?: number;
      length?: number;
      redacted?: boolean;
    };
    result: {
      sha256: string;
      project_id: string;
      total: number;
      offset: number;
      length: number;
      data_hex: string;
      /** Whether something was hidden. Only when it was asked for. */
      redacted?: boolean;
    };
  };
  "store.list_artifacts": {
    params: Listing;
    result: {
      items: { artifact_id: string; current_sha256: string | null }[];
      next_cursor: string | null;
    };
  };
  /** The parts in the archive, and which of them the owner turned off. */
  "store.list_organs": {
    params: Listing;
    result: { items: string[]; disabled: string[]; next_cursor: string | null };
  };
  "store.get_manifest": {
    params: { artifact_id: string; sha256: string };
    result: ArtifactManifest;
  };
  "store.stage_candidate": {
    params: { candidate: string; manifest: ArtifactManifest };
    result: { artifact_id: string; sha256: string };
  };
  /** Takes the next step of the accepted change that brings this version. Any other version is refused. */
  "store.approve_and_promote": {
    params: { artifact_id: string; sha256: string };
    result: RolloutStory;
  };
  "store.rollback": { params: { artifact_id: string; sha256: string }; result: RollbackReceipt };
  "store.check_drift": {
    params: { artifact_id: string };
    result: {
      artifact_id: string;
      promoted: string | null;
      live: string | null;
      drifted: boolean;
      detail: string | null;
    };
  };
  "store.archive_organ": {
    params: { artifact_id: string };
    result: { artifact_id: string; archived_sha256: string };
  };
  "store.restore_organ": {
    params: { artifact_id: string };
    result: { artifact_id: string; restored: true };
  };
  /** The part goes to the archive, and only `store.enable_organ` brings it back. */
  "store.disable_organ": StoreMethods["store.archive_organ"];
  "store.enable_organ": StoreMethods["store.restore_organ"];
}

const RETENTION = ["temporary", "session", "evidence", "permanent"] as const;
const retention = oneOf<RetentionClass>(...RETENTION);
export const listing = object<Listing>({ limit: optional(int), cursor: optional(nullable(str)) });
const artifactRef = object<{ artifact_id: string; sha256: string }>({
  artifact_id: contract("Id"),
  sha256: contract("Sha256"),
});
const artifactOnly = object<{ artifact_id: string }>({ artifact_id: contract("Id") });

export const storeSpecs: Specs<StoreMethods> = {
  "store.put_blob": {
    principals: OWNER_SYSTEM,
    writes: true,
    repeat: "same_key",
    types: { params: "BlobPut", result: "BlobStored" },
    params: object<StoreMethods["store.put_blob"]["params"]>({
      project_id: contract("Id"),
      retention_class: retention,
      data_hex: str,
    }),
    result: object<StoreMethods["store.put_blob"]["result"]>({
      sha256: contract("Sha256"),
      bytes: int,
      project_id: str,
      retention_class: retention,
    }),
  },
  "store.get_blob": {
    principals: OWNER_SYSTEM,
    writes: false,
    repeat: "none",
    types: { params: "BlobRange", result: "BlobBytes" },
    params: object<StoreMethods["store.get_blob"]["params"]>({
      sha256: contract("Sha256"),
      project_id: contract("Id"),
      offset: optional(int),
      length: optional(int),
      redacted: optional(bool),
    }),
    result: object<StoreMethods["store.get_blob"]["result"]>({
      sha256: contract("Sha256"),
      project_id: str,
      total: int,
      offset: int,
      length: int,
      data_hex: str,
      redacted: optional(bool),
    }),
  },
  "store.list_artifacts": {
    principals: OWNER_SYSTEM,
    writes: false,
    repeat: "none",
    types: { params: "Listing", result: "ArtifactPage" },
    params: listing,
    result: object<StoreMethods["store.list_artifacts"]["result"]>({
      items: list(
        object<{ artifact_id: string; current_sha256: string | null }>({
          artifact_id: contract("Id"),
          current_sha256: nullable(contract("Sha256")),
        }),
      ),
      next_cursor: nullable(str),
    }),
  },
  "store.list_organs": {
    principals: OWNER_SYSTEM,
    writes: false,
    repeat: "none",
    types: { params: "Listing", result: "OrganPage" },
    params: listing,
    result: object<StoreMethods["store.list_organs"]["result"]>({
      items: list(contract("Id")),
      disabled: list(contract("Id")),
      next_cursor: nullable(str),
    }),
  },
  "store.get_manifest": {
    principals: OWNER_SYSTEM,
    writes: false,
    repeat: "none",
    types: { params: "ArtifactRef", result: "ArtifactManifest" },
    params: artifactRef,
    result: contract("ArtifactManifest"),
  },
  "store.stage_candidate": {
    principals: SYSTEM,
    writes: true,
    repeat: "command_id",
    types: { params: "StageCandidate", result: "StagedVersion" },
    params: object<StoreMethods["store.stage_candidate"]["params"]>({
      candidate: str,
      manifest: contract("ArtifactManifest"),
    }),
    result: object<StoreMethods["store.stage_candidate"]["result"]>({
      artifact_id: contract("Id"),
      sha256: contract("Sha256"),
    }),
  },
  "store.approve_and_promote": {
    principals: OWNER_SYSTEM,
    writes: true,
    repeat: "command_id",
    types: { params: "ArtifactRef", result: "RolloutStory" },
    params: artifactRef,
    result: rolloutStory,
  },
  "store.rollback": {
    principals: OWNER_SYSTEM,
    writes: true,
    repeat: "command_id",
    types: { params: "ArtifactRef", result: "RollbackReceipt" },
    params: artifactRef,
    result: contract("RollbackReceipt"),
  },
  "store.check_drift": {
    principals: OWNER_SYSTEM,
    writes: false,
    repeat: "none",
    types: { params: "ArtifactId", result: "DriftReport" },
    params: artifactOnly,
    result: object<StoreMethods["store.check_drift"]["result"]>({
      artifact_id: contract("Id"),
      promoted: nullable(str),
      live: nullable(str),
      drifted: bool,
      detail: nullable(str),
    }),
  },
  "store.archive_organ": {
    principals: OWNER_SYSTEM,
    writes: true,
    repeat: "command_id",
    types: { params: "ArtifactId", result: "OrganArchived" },
    params: artifactOnly,
    result: object<StoreMethods["store.archive_organ"]["result"]>({
      artifact_id: contract("Id"),
      archived_sha256: contract("Sha256"),
    }),
  },
  "store.restore_organ": {
    principals: OWNER_SYSTEM,
    writes: true,
    repeat: "command_id",
    types: { params: "ArtifactId", result: "OrganRestored" },
    params: artifactOnly,
    result: object<StoreMethods["store.restore_organ"]["result"]>({
      artifact_id: contract("Id"),
      restored: literal(true),
    }),
  },
  "store.disable_organ": {
    principals: OWNER,
    writes: true,
    repeat: "command_id",
    types: { params: "ArtifactId", result: "OrganArchived" },
    params: artifactOnly,
    result: object<StoreMethods["store.disable_organ"]["result"]>({
      artifact_id: contract("Id"),
      archived_sha256: contract("Sha256"),
    }),
  },
  "store.enable_organ": {
    principals: OWNER,
    writes: true,
    repeat: "command_id",
    types: { params: "ArtifactId", result: "OrganRestored" },
    params: artifactOnly,
    result: object<StoreMethods["store.enable_organ"]["result"]>({
      artifact_id: contract("Id"),
      restored: literal(true),
    }),
  },
};
