/** What the page is told of the messenger channel and of the work in the background. The page imports this file, so nothing of Node may stand here. */

/**
 * A pairing that the owner has begun on the page. `code` is what the phone's camera reads: whoever has it can take this computer as a device of
 * the account, so it goes only to a session of this computer, and it is gone with the end of the pairing.
 */
export interface WhatsAppPairing {
  readonly state: "waiting" | "paired" | "refused" | "timeout" | "stopped" | "busy" | "failed";
  readonly code: string | null;
  readonly until_utc: string;
}

/** How the channel stands. No phone number is in it, only whether the two are given. */
export interface WhatsAppStatus {
  readonly on: boolean;
  readonly numbers: boolean;
  /** What is wrong with the file of the owner's numbers, or null. */
  readonly numbers_problem: string | null;
  /** The library that the owner installs by hand. `not_checked`: the channel is off, so nobody has looked. */
  readonly library: "installed" | "not_installed" | "not_safe" | "not_checked";
  readonly library_version: string | null;
  /** The command that installs it, for the owner to type. */
  readonly library_command: string;
  readonly paired: boolean;
  readonly connected: boolean;
  /** Whether the account of the owner may answer a question of the harness. */
  readonly answers_for_owner: boolean;
  /** The device that is allowed to answer while no phone is paired, or null. The list of the devices says so in its row. */
  readonly device_without_phone: string | null;
  /** The messages that are written and have not gone yet. */
  readonly waiting: number;
  readonly pairing: WhatsAppPairing | null;
}

/** One command that runs in the background of a conversation (plan H12). */
export interface JobView {
  readonly job_id: string;
  /** The run that has begun it. */
  readonly run_id: string;
  readonly session_id: string;
  readonly project_id: string;
  /** The command, as the model wrote it. */
  readonly title: string;
  readonly state: "running" | "ended" | "lost";
  /** How it ended, and its exit code when it has one. Null while it runs. */
  readonly end: string | null;
  readonly code: number | null;
  readonly printed_bytes: number;
  readonly started_at: string;
  readonly ended_at: string | null;
}
