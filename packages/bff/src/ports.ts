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
}
