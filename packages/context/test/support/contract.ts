/** A task contract and a pinned state for the tests. */
import type { ContractTypes } from "@harness/protocol";
import type { PinnedState } from "../../src/state.ts";

type TaskContract = ContractTypes["TaskContract"];

export function contractOf(extra: Partial<TaskContract> = {}): TaskContract {
  return {
    run_id: "run-1",
    session_id: "session-1",
    project: {
      project_id: "proj-ledger-work",
      root: "/Users/example/work/ledger",
      display_name: "ledger-work",
    },
    base_revision: null,
    contract_revision: 1,
    goal: "Δες γιατί σπάει το τεστ, χωρίς αλλαγές",
    acceptance_checks: [
      {
        check_id: "AC-3",
        kind: "person",
        description: "Η αιτία έχει βρεθεί",
        target: "Ποια είναι η αιτία;",
        required: true,
      },
    ],
    mode: "ask",
    editable_scope: [],
    tool_classes: ["read", "search", "test"],
    privacy: { local_only: true, allowed_providers: [] },
    caps: {},
    ...extra,
  };
}

export function pinnedOf(extra: Partial<PinnedState> = {}): PinnedState {
  return {
    project_id: "proj-ledger-work",
    repo_root: "/Users/example/work/ledger",
    git_branch: "fix/totals",
    git_head_sha: "4f2a9c1d".repeat(5),
    active_contract: contractOf(),
    open_acs: ["AC-3", "AC-4"],
    modified_files: ["src/totals.py", "tests/test_totals.py"],
    key_decisions: ["Τα ποσά μένουν σε ακέραια λεπτά"],
    language_preference: "el",
    active_constraints: ["χωρίς νέες εξαρτήσεις", "το API μένει ίδιο"],
    ...extra,
  };
}
