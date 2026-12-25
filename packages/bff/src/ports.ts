/**
 * What the server gets from the command line (plan Appendix C: the shared command layer). The server knows neither how a kernel is
 * started nor how a run begins. So a run from the page is the same run as one from a terminal, and this package stays below the other.
 */
import type { KernelClient } from "@harness/protocol";
import type { Begun, FileChange, NewRun, Run } from "./wire.ts";

export interface Project {
  readonly id: string;
  readonly name: string;
  readonly branch: string | null;
}

/** One model of a provider, as the page reads it. No price value: only whether one is set. */
export interface SiteModelView {
  readonly id: string;
  readonly context_window: number | null;
  readonly max_output_tokens: number | null;
  readonly priced: boolean;
}

/** One provider, as the page reads it. `secret` is the NAME of its key, never the value. */
export interface SiteProviderView {
  readonly id: string;
  readonly dialect: "openai" | "anthropic";
  readonly base_url: string;
  readonly secret: string | null;
  readonly models: readonly SiteModelView[];
}

export interface SiteModels {
  /** The digest of the file as it is on the disk; null when there is no file yet. The next change has to name it. */
  readonly revision: string | null;
  readonly default: string | null;
  readonly providers: readonly SiteProviderView[];
  readonly routing: unknown;
  readonly ask_ports: readonly number[];
}

export interface SiteProviderWrite {
  readonly id: string;
  readonly dialect: "openai" | "anthropic";
  readonly base_url: string;
  readonly secret: string | null;
  readonly models: readonly {
    readonly id: string;
    readonly context_window: number | null;
    readonly max_output_tokens: number | null;
  }[];
}

export interface SiteModelsWrite {
  readonly default: string | null;
  readonly providers: readonly SiteProviderWrite[];
}

/** What a write of the models file came to: written, not written because the file changed, or refused with the reason. */
export type SiteModelsChange =
  | { readonly kind: "written"; readonly models: SiteModels }
  | { readonly kind: "stale"; readonly revision: string | null }
  | { readonly kind: "refused"; readonly reason: string };

export interface SiteSoul {
  /** The whole persona file, as it is; empty when there is none. */
  readonly text: string;
  readonly revision: string | null;
}

export type SiteSoulChange =
  | { readonly kind: "written"; readonly revision: string }
  | { readonly kind: "stale"; readonly revision: string | null };

/** One answer of the memory program that the page can use: the value, or why the program could not be asked. */
export type SiteMemory<T> =
  | { readonly kind: "answered"; readonly value: T }
  | { readonly kind: "unavailable"; readonly reason: string };

/** One hook as the page shows it: its state, and what it is for (the event at which it runs, and whether it is a security hook). */
export interface SiteHook {
  readonly hook_id: string;
  readonly state: "off" | "ready" | "blocked" | "broken";
  readonly event: string | null;
  readonly security: boolean;
  readonly sha256: string | null;
  readonly problem: string | null;
}

/** The hooks that are here, and whether hooks are switched on. A hook runs only when it is on and approved. */
export interface SiteHooks {
  readonly is_on: boolean;
  readonly hooks: readonly SiteHook[];
}

/** A note as the memory program reads it: its path, its header and its text. Only a note that the AI may see is read at all. */
export interface SiteMemoryNote {
  readonly rel_path: string;
  readonly note: Readonly<Record<string, unknown>>;
  readonly members: Readonly<Record<string, unknown>>;
  readonly body: string;
}

/**
 * What the command line already knows about the person's setup, given as functions (never the text of its output). It reads and
 * writes the files of the app home with the command's own rules. A secret is named, never given: its value is not in any answer.
 */
export interface Site {
  readonly models: () => Promise<SiteModels>;
  /** Writes the models file only when `expected` is still its digest, and only a file that the reader would accept. */
  readonly changeModels: (
    expected: string | null,
    next: SiteModelsWrite,
  ) => Promise<SiteModelsChange>;
  readonly soul: () => Promise<SiteSoul>;
  readonly writeSoul: (expected: string | null, text: string) => Promise<SiteSoulChange>;
  /**
   * The memory search of the memory program (`harness_memory`): the hits, best first, and the step that the search ended with. The
   * program never returns a note that asks to stay away from the AI or that is in a private folder. Unavailable, with the reason, when
   * the program is not there.
   */
  readonly memorySearch?: (asked: {
    readonly project: string;
    readonly query: string;
    readonly mode: string;
    readonly limit: number;
  }) => Promise<SiteMemory<{ readonly mode: string; readonly hits: readonly unknown[] }>>;
  /** The hooks of the product and of the person, as the `hooks` command lists them. Reading only. */
  readonly hooks?: () => Promise<SiteHooks>;
  /** Brings the index of the memory program in line with the files of the person, so that the next question sees them. */
  readonly memorySync?: () => Promise<SiteMemory<null>>;
  /** One note of a project by its ID, or null when the program has no such note that the AI may see. */
  readonly memoryNote?: (
    project: string,
    note_id: string,
  ) => Promise<SiteMemory<SiteMemoryNote | null>>;
}

export interface Ports {
  /** A new connection that speaks for the person. It finds the kernel of this computer, or starts it. */
  readonly openKernel: () => Promise<KernelClient>;
  /** Begins a run in the project of this server, and lets it work on its own. Null when the server stands in no project. */
  readonly begin: ((wish: Omit<NewRun, "command_id">) => Promise<Begun>) | null;
  readonly project: Project | null;
  /** The folder of the project of this server: the files routes read inside it and nowhere else. Null when there is no project. */
  readonly root: string | null;
  /** The branch on which a run works. The kernel tells it only to the command line, so it is asked only for a run that the session may see. */
  readonly branch: (run: Run) => Promise<string | null>;
  /**
   * What is different in the files of the project since the commit of the run. `written`: files that the record of the run names.
   * With the signal nobody waits for it any more, and whatever looks at the files has to end.
   */
  readonly changes: (
    run: Run,
    written: readonly string[],
    signal: AbortSignal,
  ) => Promise<readonly FileChange[]>;
  /** Only a person at a terminal may allow what this run asks for. A script can sign in here, because it can read a code. */
  readonly needsTerminal: (run: Run) => boolean;
  /** How the program is called in a terminal, for the lines that the page offers to copy. */
  readonly command: string;
  /**
   * The connection of the system principal, the runtime of this user. `ledger.*` belongs to it, not to the owner, so a server holds it
   * only when the command that starts it gives it. Without it the sessions and the snapshots answer unavailable, and say so.
   */
  readonly openSystem?: () => Promise<KernelClient>;
  /**
   * A connection to the kernel as a paired device, by the token that the kernel gave the device once. Without it nobody pairs a device, and
   * the pairing answers unavailable.
   */
  readonly openDevice?: (token: string) => Promise<KernelClient>;
  /** Continues a session with a new goal, as `begin` begins a run. Without it a message to a session answers unavailable. */
  readonly continueRun?: (wish: {
    readonly session_id: string;
    readonly goal: string;
  }) => Promise<Begun>;
  /** The reading and the writing of the setup of the person (models, providers, persona). Without it those routes answer unavailable. */
  readonly site?: Site;
}
