/**
 * What the server gets from the command line (plan Appendix C: the shared command layer). The server knows neither how a kernel is
 * started nor how a run begins. So a run from the page is the same run as one from a terminal, and this package stays below the other.
 */
import type { ApprovalQuestion, ContractTypes, KernelClient, ModelLevel } from "@harness/protocol";
import type { RunAgents } from "./agents.ts";
import type { WhatsAppPairing, WhatsAppStatus } from "./channel-wire.ts";
import type { RunCosts } from "./costs.ts";
import type { DoctorFine, DoctorLacks } from "./doctor-values.ts";
import type { Forks } from "./fork.ts";
import type { Growing, GrowthWish } from "./grow-wire.ts";
import type { RecordedNumbers } from "./metrics.ts";
import type { ModelsNow } from "./models-now.ts";
import type { ChangeNotShown, ChannelState, Heard, Spoken } from "./phone-wire.ts";
import type { GivenPicture } from "./picture-wire.ts";
import type {
  Begun,
  CommandLine,
  FileChange,
  MessageMode,
  NewRun,
  OrderView,
  Run,
  UnreadWords,
} from "./wire.ts";

export interface Project {
  readonly id: string;
  readonly name: string;
  /** The branch on which it is now, or null. The person goes to another one while the page is open. */
  readonly branch: () => Promise<string | null>;
}

/** One model of a provider, as the page reads it. No price value: only whether one is set. */
export interface SiteModelView {
  readonly id: string;
  readonly context_window: number | null;
  readonly max_output_tokens: number | null;
  /** The most that a picture costs with it. Null: it gets none. */
  readonly most_tokens_per_picture: number | null;
  /** The levels of effort that it takes. Null: it is told none. */
  readonly efforts: readonly string[] | null;
  readonly priced: boolean;
}

/** One provider, as the page reads it. `secret` is the NAME of its key, never the value. */
export interface SiteProviderView {
  readonly id: string;
  readonly dialect: "openai" | "openai-responses" | "anthropic";
  readonly base_url: string;
  readonly secret: string | null;
  /** The names of the keys behind the first one, in the order in which they are used. Absent: there are none. */
  readonly more_keys?: readonly string[];
  readonly models: readonly SiteModelView[];
}

export interface SiteModels {
  /** The digest of the file as it is on the disk; null when there is no file yet. The next change has to name it. */
  readonly revision: string | null;
  readonly default: string | null;
  readonly providers: readonly SiteProviderView[];
  readonly routing: unknown;
  readonly ask_ports: readonly number[];
  /** The second names that the person has given models, by their letters. */
  readonly aliases: readonly SiteAlias[];
  /** Why the file of the names cannot be read. The models are there all the same. */
  readonly aliases_problem: string | null;
}

export interface SiteAlias {
  readonly name: string;
  /** `provider/model`. */
  readonly model: string;
  /** This model is not set up any more, and the name waits for it. */
  readonly is_gone: boolean;
}

export interface SiteProviderWrite {
  readonly id: string;
  readonly dialect: "openai" | "openai-responses" | "anthropic";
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
  /** The version before the last change, which a person may go back to; null when there is none. */
  readonly previous: string | null;
}

/** The count of the persona in tokens, as a run makes it: of the text as a run reads it, and for the model that needs the most tokens. */
export type SiteSoulCount =
  | { readonly kind: "counted"; readonly tokens: number }
  /** No tokenizer for one of the models: the most tokens that the text is expected to have, and the page says so. */
  | { readonly kind: "estimated"; readonly tokens: number }
  | { readonly kind: "unavailable"; readonly reason: string };

export type SiteSoulChange =
  | { readonly kind: "written"; readonly revision: string }
  | { readonly kind: "stale"; readonly revision: string | null };

/** One planned moment of a job: as the person reads it (on the clock of the job's zone), and in UTC. */
export interface SiteJobMoment {
  readonly local: string;
  readonly utc: string;
}

/** One execution of a job. A run has its own page; a moment that was missed or held has none. */
export interface SiteJobRun {
  readonly exec_id: string;
  readonly status: string;
  readonly scheduled: string;
  readonly run_path: string | null;
  readonly summary: string | null;
}

/** One job of the settings page, as the program reads it. A job that cannot be read has its problem and no moments. */
export interface SiteJob {
  readonly job_id: string;
  readonly name: string;
  readonly enabled: boolean;
  /** One sentence: who has paused it, and when. Null for a job that is not paused, and for one that cannot be read. */
  readonly paused: string | null;
  /** One sentence of a one-time job whose moment has passed: nothing starts it by itself, and it cannot be resumed. Else null. */
  readonly over: string | null;
  readonly schedule: string | null;
  readonly timezone: string | null;
  readonly next: readonly SiteJobMoment[];
  /** A planned moment that has come and for which nothing has begun yet. */
  readonly due_utc: string | null;
  readonly asked_utc: string | null;
  readonly consecutive_failures: number;
  readonly rights: readonly { readonly permission: string; readonly scopes: readonly string[] }[];
  /** The kernel holds every run of it to them. */
  readonly rights_applied: boolean;
  readonly last: SiteJobRun | null;
  readonly history: readonly SiteJobRun[];
  readonly missed: number;
  readonly missed_more: boolean;
  readonly problem: string | null;
}

export interface SiteJobs {
  readonly items: readonly SiteJob[];
  readonly next_cursor: string | null;
}

/** The pictures that a person puts into a message field. Neither part says where one lies. */
export interface SitePictures {
  /**
   * Makes it anew from its points and keeps it. `model` is the one of the conversation, and null is the chosen one. Refused: that model gets none,
   * or it is no picture that can be read here.
   */
  readonly give: (
    bytes: Uint8Array,
    model: string | null,
  ) => Promise<
    GivenPicture | { readonly refused: "ERR_PICTURE_UNSEEN" | "ERR_PICTURE"; readonly why: string }
  >;
  /** What stands in the words of a message for each of them, in this order. Null: one of them is not kept any more. */
  readonly marks: (ids: readonly string[]) => Promise<readonly string[] | null>;
}

/** What a person has written for a new job: when, in words, and what the job says. */
export interface SiteJobWish {
  readonly name: string;
  readonly when: string;
  readonly text: string;
  readonly timezone: string;
}

/** What a person sees before the yes. Nothing is saved yet. */
export interface SiteJobProposal {
  readonly name: string;
  readonly timezone: string;
  readonly schedule: string;
  readonly next: readonly SiteJobMoment[];
  readonly notes: readonly string[];
}

/** One job as the lasting program speaks of it: which one, and when, on the clock of its zone and in UTC. */
export interface SiteDaemonJob {
  readonly job_id: string;
  readonly name: string;
  readonly at: SiteJobMoment;
}

/** The lasting program (`daemon`): whether it runs, what it did last, what comes next, and what waits for the person. The same in the terminal. */
/** One step of a night: a weakness that was shown again, a change that was proposed, or its proof. */
export interface SiteNightStep {
  readonly what: string;
  /** The ID of the case or of the change. */
  readonly about: string;
  /** The part of the harness that would change. */
  readonly part: string | null;
  readonly began_utc: string;
  readonly seconds: number | null;
  readonly attempts: number | null;
  /** Null is unknown, and never zero. */
  readonly tokens: number | null;
  readonly cost_usd: number | null;
  /** `stopped`: it goes on in a later night. */
  readonly result: string;
  /** The code that has decided. */
  readonly why: string | null;
  readonly model: string | null;
  readonly critic: string | null;
  /** False: no other model was there, so the one that did the work has judged too. */
  readonly critic_is_another: boolean | null;
}

/** What the harness did for itself in one night. No word of a conversation is in it. */
export interface SiteNight {
  readonly night: string;
  readonly began_utc: string;
  readonly ended_utc: string | null;
  readonly code: string | null;
  /** One sentence for the person. */
  readonly said: { readonly en: string; readonly el: string };
  /** What the same night did about unused skills and notes that say something twice, when that is new. */
  readonly curated?: { readonly en: string; readonly el: string };
  readonly steps: readonly SiteNightStep[];
}

export interface SiteDaemon {
  readonly running: boolean;
  readonly pid: number | null;
  /** Since when it holds the home, as the kernel says it. */
  readonly since: string | null;
  readonly last_look_at: string | null;
  readonly last_away: {
    readonly kind: "sleep" | "clock";
    readonly ms: number;
    readonly at: string;
  } | null;
  readonly last_error: {
    readonly at: string;
    readonly code: string;
    readonly words: string;
  } | null;
  readonly scheduler: {
    /** The jobs begin by themselves only while the program runs. */
    readonly on: boolean;
    readonly jobs: number;
    readonly at_work: readonly SiteDaemonJob[];
    readonly last:
      | (SiteDaemonJob & {
          readonly status: string;
          readonly status_text: string;
          readonly ended_utc: string | null;
          readonly run_path: string | null;
        })
      | null;
    readonly next:
      | (SiteDaemonJob & {
          /** Why it has not begun although its time has come: what the kernel says background work waits for, or `away`. Else nothing. */
          readonly waits_for: readonly string[];
        })
      | null;
    /** Jobs that nobody can read, so they never begin. */
    readonly unreadable: number;
    /** What the reminders without a channel have said since yesterday, the newest first. No message has brought their words to anybody. */
    readonly said: readonly (SiteDaemonJob & { readonly text: string })[];
  };
  readonly channels: readonly {
    readonly name: string;
    readonly on: boolean;
    /** Whether a phone is paired. Null while the channel is off, and when its part of the program is not there: then nobody has looked. */
    readonly paired: boolean | null;
    readonly running: boolean;
    readonly pid: number | null;
    readonly last_end: string | null;
    readonly next: string | null;
  }[];
  readonly nightly: {
    readonly on: boolean;
    readonly last_end: string | null;
    readonly next: string | null;
    readonly failed: readonly string[];
    /** The steps that go on in the next night, because this one had no more time. */
    readonly unfinished: readonly string[];
    readonly hour: number;
    readonly minutes: number;
    /** What the harness has tried for itself in the last nights, the newest first. */
    readonly nights: readonly SiteNight[];
  };
  /** What nobody but the person can answer. */
  readonly waiting: {
    readonly count: number;
    readonly questions: readonly {
      /** What the person types after `approve` or `deny`. */
      readonly code: string;
      readonly summary: string;
      readonly expires_at_utc: string;
      readonly run_id: string | null;
    }[];
    /** Changes of the harness itself, by their IDs. */
    readonly changes: readonly string[];
    /** Messages of which nobody knows whether they arrived. */
    readonly deliveries: number;
    /** Jobs that their failures have paused. They run again when the person has repaired the cause and resumes them. */
    readonly jobs: readonly { readonly job_id: string; readonly name: string }[];
  };
  /** The last recovery after a sleep: what was skipped and which questions have expired. */
  readonly woken: {
    readonly at: string;
    readonly from: string;
    readonly is_done: boolean;
    readonly is_sent: boolean;
    readonly text: string;
  } | null;
}

/** One row of the table of the network, as the page shows it. The words of a row are the page's, under its `id`. */
export interface SiteNetworkRow {
  /** Never changed once a page shows it. */
  readonly id: string;
  /** The files that open a connection, wait for one, or start a program that can, as paths of the repository. */
  readonly files: readonly string[];
  /** The switch, the file or the option that decides it, by its name; null when none does. */
  readonly setting: string | null;
  /** When it connects in a new profile: never, when a person asks, once its setting is there, while a command of the person runs, in tests. */
  readonly default: "off" | "when_asked" | "by_setting" | "by_command" | "tests_only";
  /** Where it connects, or who comes to it. `anywhere` is a program of somebody else, which the harness does not hold back. */
  readonly reach:
    | "provider"
    | "collector"
    | "tool_server"
    | "anywhere"
    | "feeds"
    | "allowed_hosts"
    | "stored_computers"
    | "repository"
    | "home_network"
    | "this_computer";
  readonly canBeOff: boolean;
  /** Null when it waits each time for a person or a test, so there is no "now" of it. */
  readonly on_now: boolean | null;
  /** The one host to which its setting lets it go, with the port. Null when none is set, or when what is set does not count. */
  readonly host: string | null;
}

export interface SiteNetwork {
  readonly rows: readonly SiteNetworkRow[];
}

/** One row of the table of the home: a folder or a file under it. */
export interface SiteStoragePlace {
  /** The page's words of the row are under it. */
  readonly id: string;
  /** Under the home, with slashes. */
  readonly path: string;
  /** What a person may delete by hand: nothing, only the older copies in it, or all of it once the harness is stopped. */
  readonly may: "never" | "older" | "stopped";
}

/** One row with its count. `state` says whether the count is complete, partly, or was not in time. */
export interface SiteStorageRow extends SiteStoragePlace {
  readonly state: "missing" | "counted" | "partly" | "late";
  readonly bytes: number;
  readonly files: number;
}

export interface SiteStorage {
  readonly rows: readonly SiteStorageRow[];
  /** What lies in the home and has no row, by its path under the home. */
  readonly others: readonly string[];
  /** The newest copy of the ledger, or null when there is none. Its time is the one in its name. */
  readonly backup: { readonly path: string; readonly at_ms: number; readonly bytes: number } | null;
  /** True when every row is counted in full, or is missing. */
  readonly complete: boolean;
}

/** One answer of a program that the page can use: the value, or why the program could not be asked. */
export type SiteMemory<T> =
  | { readonly kind: "answered"; readonly value: T }
  | { readonly kind: "unavailable"; readonly reason: string };

/** A hearing engine of the voice program: `missing` is empty when it is there, and says what is missing when it is not. */
export interface SiteVoiceHearing {
  readonly name: string;
  readonly missing: string;
  readonly license: string;
  readonly is_checked: boolean;
}

/** A speaking engine: for each language empty when it speaks it, and the sentence of what is missing when it does not. */
export interface SiteVoiceSpeech {
  readonly name: string;
  readonly el: string;
  readonly en: string;
  readonly license: string;
  readonly is_checked: boolean;
}

/** What the voice program has. Asking it starts no engine and gives no sound. */
export interface SiteVoice {
  readonly hearing: readonly SiteVoiceHearing[];
  readonly speech: readonly SiteVoiceSpeech[];
  readonly ffmpeg: boolean;
  readonly wall: string;
}

/** One hook as the page shows it: its state, and what it is for (the event at which it runs, and whether it is a security hook). */
export interface SiteHook {
  readonly hook_id: string;
  readonly state: "off" | "ready" | "blocked" | "broken";
  readonly event: string | null;
  readonly security: boolean;
  readonly sha256: string | null;
  readonly problem: string | null;
  /** Its newest runs, the newest first. */
  readonly lately: readonly SiteHookRun[];
}

/** One run of a hook: when it ended, how, what it decided, and what counted for the step. */
export interface SiteHookRun {
  readonly at: string;
  readonly run_id: string;
  readonly status: ContractTypes["HookStatus"];
  /** Null: it gave no answer that counts. */
  readonly decision: ContractTypes["HookAction"] | null;
  readonly verdict: "allow" | "ask" | "deny";
  /** The first lines of its words. Null: it has said nothing, or its words are not kept any more. */
  readonly said: string | null;
  readonly is_cut: boolean;
}

/** The hooks that are here, and whether hooks are switched on. A hook runs only when it is on and approved. */
export interface SiteHooks {
  readonly is_on: boolean;
  readonly hooks: readonly SiteHook[];
}

/** One permission rule that the person has, in their file. The kernel reads it, and nobody else decides by it. */
export interface SiteRule {
  readonly id: string;
  readonly decision: string;
  readonly about: "command" | "path" | "tool";
  readonly reason: string;
  /** It came from a yes to all commands of one kind, so `rules withdraw` takes it back. The others are in the hand of the person alone. */
  readonly is_always: boolean;
  /** The day of that yes, when the rule still says it. */
  readonly said_on: string | null;
}

/** What a project folder may start by itself, as the person has said, and which of it is another one since. */
export interface SiteFolder {
  readonly root: string;
  readonly answer: "yes" | "no";
  readonly decided_at: string;
  readonly starts: readonly {
    readonly kind: "server" | "tests";
    readonly name: string;
    readonly file: string;
    readonly what: string;
    readonly is_same: boolean;
  }[];
}

/** What the folder of this project starts by itself, as it is now, for the yes or the no of the person (plan §6.1). */
export interface SiteFolderAsk {
  readonly root: string;
  /** Of everything that it starts. The answer is for exactly this. */
  readonly sha256: string;
  /** What the person has said about all of it, as it is now. */
  readonly answer: "yes" | "no" | null;
  /** Its tests start without any other question, so without an answer they do not run. */
  readonly waits: boolean;
  readonly title: Both<string>;
  readonly rows: Both<readonly (readonly [name: string, text: string])[]>;
}

/** Every yes and no of the person that counts from one task to the next. */
export interface SitePermissions {
  readonly rules: readonly SiteRule[];
  readonly folders: readonly SiteFolder[];
}

/** One thing that the doctor looked at: what it says, and the next step when something is missing. */
export interface SiteFinding {
  readonly id: string;
  readonly name: string;
  readonly state: "ok" | "limited" | "missing";
  readonly says: string;
  /** The key of `says`: the page shows its own words under it, when it has some for it. */
  readonly key: string;
  /** What the sentence is about, for the words of the page: `DoctorFine` and `DoctorLacks` say what each key has. */
  readonly values?: NonNullable<DoctorFine[keyof DoctorFine] | DoctorLacks[keyof DoctorLacks]>;
  readonly next?: string;
  readonly next_key?: string;
}

/** The report of the `doctor` command. It is ready when nothing is missing without which nothing works. */
export interface SiteDoctor {
  readonly is_ready: boolean;
  readonly checks: readonly SiteFinding[];
}

export interface SiteFirstGuide {
  readonly is_seen: boolean;
}

/** The model servers that have answered, and the ports that were asked. One that wants a key names no model. */
export interface SiteAnswering {
  readonly ports: readonly number[];
  readonly servers: readonly {
    readonly port: number;
    readonly needs_key: boolean;
    readonly models: readonly string[];
  }[];
}

/** What a person decides about a skill. */
export type SkillChange = "pin" | "unpin" | "archive" | "restore";

/** One skill as the curator lists it. `state` is what its account says: new, active, stale or archived. */
export interface SiteSkill {
  readonly skill: string;
  readonly name: string;
  readonly description: string;
  readonly source: "installed" | "built-in" | "project" | string;
  readonly only_by_name: boolean;
  readonly asks_for: readonly string[];
  readonly state: "new" | "active" | "stale" | "archived" | string;
  readonly is_pinned: boolean;
  /** Tasks that got its text. Null when nobody can know. */
  readonly uses: number | null;
  readonly last_used_utc: string | null;
}

/** The skills of the person: the part of the prompt about them, each skill, the ones put away, and the folders that are no skill. */
export interface SiteSkills {
  readonly listing: {
    readonly text: string;
    readonly tokens: number;
    readonly shown: readonly string[];
    readonly left: number;
    /** The profile of the model that counted the tokens; empty when the count was an estimate. */
    readonly counted_with: string;
  };
  readonly skills: readonly SiteSkill[];
  /** Whether the use of the skills is counted now. */
  readonly counts_use: boolean;
  /** The IDs of the skills that are put away: a person can bring them back. */
  readonly away: readonly string[];
  readonly problems: readonly {
    readonly where: string;
    readonly code: string;
    readonly reason: string;
  }[];
}

/** A sender of webhooks: the event that a message of it stands for. `secret` is the NAME of its secret, never the value. */
export interface SiteSender {
  readonly name: string;
  readonly event: string;
  readonly secret: string;
  readonly has_secret: boolean;
  /** Messages of it that no job has taken yet. */
  readonly waiting: number;
  /** The active jobs that a message of it starts, by their names. */
  readonly starts: readonly string[];
}

/** A server of MCP tools. Its variables and headers are named, and their values stay in the file. */
export interface SiteToolServer {
  readonly name: string;
  readonly kind: "stdio" | "http";
  /** The program with its arguments, or the address. */
  readonly runs: string;
  readonly variables: readonly string[];
  /** `own` is for every project; `project` came with the project and is read in place. */
  readonly from: "own" | "project";
  readonly path: string;
  /** Another one with this name counts in its place. */
  readonly is_hidden: boolean;
  /** Variables and headers with a credential, which it does not get. */
  readonly without: readonly string[];
}

export interface SiteToolServers {
  readonly servers: readonly SiteToolServer[];
  /** What is left out of the files, and why. */
  readonly notes: readonly { readonly path: string; readonly text: string }[];
}

/** When a conversation is shortened, and how much room the learned rules have. */
export interface SitePolicy {
  readonly trigger_ratio: number;
  readonly procedural_allowance_tokens: number;
}

export interface SiteModelPolicies {
  readonly model_id: string;
  /** What the harness has learned for this model and has in use. `problem`: its file cannot be read, so it does not count. */
  readonly learned:
    | (SitePolicy & { readonly artifact_id: string; readonly sha256: string })
    | { readonly artifact_id: string; readonly problem: string }
    | null;
  readonly profiles: readonly (SitePolicy & {
    readonly profile_id: string;
    readonly source: "owner" | "project" | "stored";
    readonly status: string;
    readonly model_version: string;
  })[];
}

/** The policies of the context of each model that is known here. `order` says which one counts when a model has several. */
export interface SitePolicies {
  readonly order: readonly ["owner", "project", "learned", "stored", "default"];
  readonly default: SitePolicy;
  readonly models: readonly SiteModelPolicies[];
}

/** A note as the memory program reads it: its path, its header and its text. Only a note that the AI may see is read at all. */
export interface SiteMemoryNote {
  readonly rel_path: string;
  readonly note: Readonly<Record<string, unknown>>;
  readonly members: Readonly<Record<string, unknown>>;
  readonly body: string;
}

/** A line of a file as a change makes it: `+` comes, `-` goes away, a space stays, and `~` marks lines left out between two parts. */
export interface SiteChangeLine {
  readonly sign: " " | "+" | "-" | "~";
  readonly old: number | null;
  readonly now: number | null;
  readonly text: string;
}

/** One file of a change. `missing` counts the lines that are left out; 0 when all of them are shown. */
export interface SiteChangeFile {
  readonly path: string;
  readonly how: "new" | "changed" | "deleted";
  readonly added: number;
  readonly removed: number;
  readonly lines: readonly SiteChangeLine[];
  /** Why there are no lines, or not all of them. */
  readonly why: string | null;
  readonly missing: number;
}

export type SiteChangeLines =
  | { readonly kind: "answered"; readonly files: readonly SiteChangeFile[] }
  | { readonly kind: "damaged"; readonly reason: string };

/** The folder that the engine has written about a change of the program: what was found out about it, and whether that still holds. */
export type SiteBundle =
  | {
      readonly kind: "answered";
      /** Below the home of the harness. */
      readonly folder: string;
      /** Its `REPORT.md`, for a person to read. */
      readonly report: string;
      readonly state: "current" | "outdated";
      /** Why it is outdated, in the words of the engine. */
      readonly why: readonly string[];
    }
  | { readonly kind: "unavailable"; readonly reason: string };

/** What a person has changed by hand in the files of a part that is in use, against the version that the harness has written. */
export interface SitePartEdits {
  readonly artifact_id: string;
  readonly drifted: boolean;
  /** The digest of the files as they lie there now. Whoever lets them go names exactly this one. Null: they were deleted. */
  readonly live_sha256: string | null;
  readonly files: readonly SiteChangeFile[];
}

/** What one model that is set up may change in the harness, for exactly the version that its server has now. */
export interface SiteModelLevel {
  readonly provider_id: string;
  readonly model_id: string;
  readonly version: string;
  readonly quantization: string | null;
  readonly level: ModelLevel;
}

/** The numbers that the engine counts for one plugin in the last 30 days (the Homeostasis metrics). */
export interface SiteOrganNumbers {
  readonly uses: number;
  readonly errors: number;
  readonly wrong: number;
  readonly offered: number;
  readonly days_in_state: number;
  readonly prompt_tokens_30d: number | null;
}

/** One plugin as the terminal's `plugins` command shows it: its kind and state in words, its numbers, and why it cannot be put away now. */
export interface SiteOrgan {
  readonly organ_id: string;
  readonly kind: string | null;
  readonly kind_text: string;
  readonly state: string;
  readonly state_text: string;
  readonly ring: string | null;
  readonly pinned: boolean;
  readonly at_work: boolean;
  readonly numbers: SiteOrganNumbers;
  readonly reason: string;
  readonly reason_text: string;
  /** Why the owner cannot put it away now, with the code and the words of the terminal; null when it can be put away. */
  readonly why_stays: { readonly code: string; readonly text: string } | null;
  /** When it came back from the archive or was turned on again. Absent when its account does not know the state before this one. */
  readonly came_back_utc?: string;
}

/** A plugin, or a newer version of one, that is not in use yet: it has to win its trial first, and then the person says yes to it. */
export interface SiteOrganComing {
  readonly organ_id: string;
  readonly candidate_id: string;
  /** What is set aside for its trial, or that nobody can try it, in the words of the terminal. */
  readonly text: string;
  /** What begins the trial in the terminal, or takes the change back when nobody can try it. */
  readonly command: string;
  readonly can_be_tried: boolean;
}

/** A change of a plugin that waits for the person, as the terminal lists it under "waits". */
export interface SiteOrganWait {
  readonly organ_id: string;
  readonly kind: string;
  readonly text: string;
  readonly reason: string;
  readonly reason_text: string;
  readonly numbers: SiteOrganNumbers;
}

export type SiteOrgansView =
  | {
      readonly kind: "answered";
      readonly switched_on: boolean;
      readonly evolves: boolean;
      readonly automatic: boolean;
      /** The eight kinds of organ, in the order of the contract, with their words. */
      readonly kinds: readonly { readonly kind: string; readonly text: string }[];
      readonly metrics: readonly string[];
      readonly organs: readonly SiteOrgan[];
      /** What is on its way into use. Absent: this server does not say it. */
      readonly coming?: readonly SiteOrganComing[];
      readonly waits: readonly SiteOrganWait[];
      readonly problems: readonly { readonly code: string; readonly text: string }[];
    }
  | { readonly kind: "unavailable"; readonly reason: string };

/** What a person asks for with a plugin: into the archive, back out of it, or on again after they had turned it off. */
export interface SiteOrganWish {
  readonly organ_id: string;
  readonly act: "archive" | "restore" | "enable";
  readonly command_id: string;
  readonly language: "en" | "el";
}

/** How that went, as the engine of the terminal says it. A refusal comes with the words of the terminal. */
export type SiteOrganMoved =
  | {
      readonly kind: "moved";
      readonly organ_id: string;
      readonly before: string;
      readonly after: string;
    }
  | { readonly kind: "refused"; readonly code: string; readonly text: string };

/** Counts of one kind of task: the sum of what is known, and how many tries it is not known for. */
export interface SiteCostCounted {
  readonly sum: number;
  readonly unknown: number;
}

/** One kind of task in the month's costs, as the terminal's `costs` gives it. */
export interface SiteCostGroup {
  readonly taskClass: string;
  readonly tries: number;
  readonly verified: number;
  readonly inputFresh: SiteCostCounted;
  readonly inputCached: SiteCostCounted;
  readonly output: SiteCostCounted;
  readonly usd: SiteCostCounted;
  /** So many tries have no price, because a model on this computer did them. */
  readonly unpriced: number;
  readonly wallMs: SiteCostCounted;
  readonly cacheShare: number | null;
  readonly usdPerVerified: number | null;
}

/** The month's costs as the terminal's `costs` counts them (plan §15). The page reads them; nothing here is counted again. */
export interface SiteCosts {
  readonly since: string | null;
  readonly report: {
    readonly groups: readonly SiteCostGroup[];
    readonly all: SiteCostGroup;
    readonly allInUsdPerVerified: number | null;
  };
  readonly isWhole: boolean;
  readonly shared: { readonly tokens: number | null; readonly usd: number | null };
  readonly at_most_tokens: number;
  readonly later_day: string | null;
  readonly limits: readonly unknown[];
  readonly adds: readonly unknown[] | null;
}

/**
 * What the command line already knows about the person's setup, given as functions (never the text of its output). It reads and
 * writes the files of the app home with the command's own rules. A secret is named, never given: its value is not in any answer.
 */
export interface Site {
  /** The plugins as the terminal's `plugins` command accounts them, in the language asked. Reading only. */
  readonly organsView?: (language: "en" | "el") => Promise<SiteOrgansView>;
  /** Moves a plugin as the terminal does it: the files in the store and the account of the plugin together, so its 30 days are right after it. */
  readonly moveOrgan?: (wish: SiteOrganWish) => Promise<SiteOrganMoved>;
  /** The costs of this month, as the terminal's `costs` counts them. Reading only. */
  readonly costsView?: () => Promise<SiteCosts>;
  /**
   * What a change of one candidate does, file by file, as the terminal shows it: how each file changes, its lines with a sign, and how
   * many lines are left out. Reading only. `null`: the kernel has no such candidate. `damaged`: a file of the store is not what its
   * manifest says, so no line of it is shown. With `onlyNumbers` the same files come without their lines, for a list of many changes: a
   * version never changes, so its numbers are counted once.
   */
  readonly linesOfChange?: (
    candidate_id: string,
    onlyNumbers?: boolean,
  ) => Promise<SiteChangeLines | null>;
  /**
   * The bundle of a change of the program (`store/prs/ID`). Reading only: `null` when the engine has written none. `unavailable`: the
   * engine cannot say whether it still holds, for example in an installed program, which has no checkout to compare it with.
   */
  readonly bundleOfChange?: (candidate_id: string) => Promise<SiteBundle | null>;
  /** The edits of a person in the files of one part, in both versions. Reading only. */
  readonly editsOfPart?: (artifact_id: string) => Promise<SitePartEdits>;
  /** The level of every model that is set up. The servers of this computer are asked for the version of their models, and nobody else is. */
  readonly modelLevels?: () => Promise<readonly SiteModelLevel[]>;
  readonly models: () => Promise<SiteModels>;
  /** Writes the models file only when `expected` is still its digest, and only a file that the reader would accept. */
  readonly changeModels: (
    expected: string | null,
    next: SiteModelsWrite,
  ) => Promise<SiteModelsChange>;
  readonly soul: () => Promise<SiteSoul>;
  readonly writeSoul: (expected: string | null, text: string) => Promise<SiteSoulChange>;
  /** Counts the text in tokens. It changes nothing. */
  readonly soulCount?: (text: string) => Promise<SiteSoulCount>;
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
  /** Reading only: whoever takes something back does it in the terminal. */
  readonly permissions?: () => Promise<SitePermissions>;
  /** Null: the server stands in no project, or its folder starts nothing. */
  readonly folder?: () => Promise<SiteFolderAsk | null>;
  /** Null when the folder starts something else than what has this digest, and then nothing is written. */
  readonly answerFolder?: (sha256: string, answer: "yes" | "no") => Promise<SiteFolderAsk | null>;
  /** What the `doctor` command finds. It changes nothing, sends no key and starts no model. */
  readonly doctor?: () => Promise<SiteDoctor>;
  /** The skills with their descriptions, as the curator lists them. */
  readonly skills?: () => Promise<SiteMemory<SiteSkills>>;
  /** The engines of the voice program that are there and those that are not, and what speaks each language. Asking starts none. */
  readonly voiceStatus?: () => Promise<SiteMemory<SiteVoice>>;
  /** What somebody has said in a recording of a phone, as the voice program hears it. Nothing is begun with it. */
  readonly hear?: (sound: Uint8Array) => Promise<Heard>;
  /** The sound of an answer, from the same program, with the owner's switch for it. */
  readonly say?: (text: string, form: "ogg" | "wav") => Promise<Spoken>;
  readonly pictures?: SitePictures;
  /** All that the owner sees of the messenger channel. It opens no connection. Null: the plugin of the channel is not in this installation. */
  readonly whatsApp?: () => Promise<WhatsAppStatus | null>;
  /**
   * Begins the pairing of the owner's phone, or gives the one that is under way. A text: why it cannot begin, with the next step. Null as above.
   */
  readonly pairWhatsApp?: () => Promise<WhatsAppPairing | string | null>;
  /** Ends a pairing that is under way. Nothing of it is kept. */
  readonly stopPairing?: () => Promise<WhatsAppPairing | null>;
  /** The tool that is being made for this page, or the last one. Null: nobody has asked for one since the server began. */
  readonly growing?: () => Growing | null;
  /** Begins to make a tool, or gives the one that is under way. The answer comes at once, and `growing` tells the rest. */
  readonly grow?: (wish: GrowthWish) => Growing;
  /** Ends the work that is under way. What the engine has kept is used the next time. */
  readonly stopGrowing?: () => Promise<Growing | null>;
  /** How the channel to the owner's messenger stands, in one word. It opens no connection. */
  readonly channelState?: () => Promise<ChannelState>;
  /** A person pins a skill, puts it away or brings it back. A refusal is an error with the code of the curator. */
  readonly changeSkill?: (skill: string, change: SkillChange) => Promise<unknown>;
  readonly senders?: () => Promise<readonly SiteSender[]>;
  /**
   * Sets up a sender of webhooks. Without a `secret` one is made, and `value` is the only time that it is shown. A secret of the sender
   * itself is not repeated.
   */
  readonly addSender?: (sender: {
    readonly name: string;
    readonly event: string;
    readonly secret: string | null;
    /** Without it a name that is taken is refused: the secret of the sender with this name would count no more. */
    readonly replaces: boolean;
  }) => Promise<{
    readonly name: string;
    readonly event: string;
    readonly path: string;
    readonly value: string | null;
  }>;
  readonly dropSender?: (name: string) => Promise<void>;
  readonly toolServers?: () => Promise<SiteToolServers>;
  /** The table of what on this computer may use the network, and whether each row may connect now. The rows are the product's own. */
  readonly network?: () => Promise<SiteNetwork>;
  /** The folders that the harness keeps under its home, with their sizes and whether they may go; and the newest copy of the ledger. */
  readonly storage?: () => Promise<SiteStorage>;
  /** The jobs of one page, each with its schedule, its next moments and its runs. Nothing is started by reading them. */
  readonly jobsView?: (query: {
    readonly cursor?: string;
    readonly limit?: number;
    readonly language?: string;
  }) => Promise<SiteJobs>;
  /** The lasting program, its jobs, its channels and what waits for the person. Nothing is started or taken by reading it. */
  readonly daemonView?: (query: { readonly language?: string }) => Promise<SiteDaemon>;
  /** The contract of a new job, before the yes. Nothing is saved. */
  readonly proposeJob?: (wish: SiteJobWish) => Promise<SiteJobProposal>;
  /** The yes: saves the job only when the moments that it finds now are the ones that were shown. Returns the job as the kernel keeps it. */
  readonly saveJob?: (
    wish: SiteJobWish & { readonly shown: readonly string[] },
  ) => Promise<unknown>;
  /** Goes on with a paused job from now: what came during the pause does not run. Returns the job as the kernel keeps it. */
  readonly resumeJob?: (jobId: string) => Promise<unknown>;
  /** Writes a server into the person's own file, for every project. It starts nothing: a run asks before it starts one. */
  readonly addToolServer?: (server: {
    readonly name: string;
    readonly settings: Readonly<Record<string, unknown>>;
    readonly replaces: boolean;
  }) => Promise<void>;
  /** Takes a server out of the person's own file. The files of a project stay as they are. */
  readonly dropToolServer?: (name: string) => Promise<void>;
  readonly contextPolicies?: () => Promise<SitePolicies>;
  /** Whether the person has seen the first guide of the page. The mark is kept on this computer, not in a browser. */
  readonly firstGuide?: () => Promise<SiteFirstGuide>;
  readonly seeFirstGuide?: () => Promise<SiteFirstGuide>;
  /** Asks the ports that `models find` asks. It sends no key, loads no model, and keeps nothing of what it hears. */
  readonly answeringModels?: () => Promise<SiteAnswering>;
  /** One note of a project by the path of its file, or null when the program has no such note that the AI may see. */
  readonly memoryNote?: (
    project: string,
    rel_path: string,
  ) => Promise<SiteMemory<SiteMemoryNote | null>>;
  /**
   * Brings the memory's index in line with its files, as a search does. The index is filled only when the program reads the files, so
   * a list of what waits is empty after a fresh start until this has run. Unavailable, with the reason, when the program is not there.
   */
  readonly memoryReadFiles?: () => Promise<SiteMemory<null>>;
  /** A person forgets a note: its file, its index entry and its vector go. The program answers with what may still have its words. */
  readonly memoryForget?: (note: string) => Promise<SiteMemoryChange<SiteForgotten>>;
  /** The corrected claim of a note, kept as a note of its own: it ends the old one when it is confirmed, and says what it waits for. */
  readonly memoryCorrect?: (
    note: string,
    claim: SiteClaim,
  ) => Promise<SiteMemoryChange<SiteRemembered>>;
  /** The index is made again from the files. The decisions about the notes are kept apart from it, so they stay. */
  readonly memoryRebuild?: () => Promise<SiteMemoryChange<readonly SiteMemoryProblem[]>>;
}

/** The answer of one change of the memory program: done, refused with the program's code, or not asked at all. */
export type SiteMemoryChange<T> =
  | { readonly kind: "done"; readonly value: T }
  | { readonly kind: "refused"; readonly code: string; readonly message: string }
  | { readonly kind: "unavailable"; readonly reason: string };

/** What a forgetting left: the note, the copies of the database that still have it, and the notes that were made from it. */
export interface SiteForgotten {
  readonly note_id: string;
  readonly backups: readonly string[];
  readonly made_from_it: readonly string[];
  readonly kept_ended: readonly string[];
}

/** A correction as the program keeps it: the note now, and why it waits for a yes (empty when it does not). */
export interface SiteRemembered {
  readonly note: Readonly<Record<string, unknown>>;
  readonly is_new: boolean;
  readonly waits: string;
  readonly still_in_force: readonly string[];
}

/**
 * The text of a note that a person sends as a correction. The program keeps the subject and the other members of the old note.
 * `layer` is the name the program keeps notes under (working, episodic, semantic or procedural), not the folder of the file.
 */
export interface SiteClaim {
  readonly project: string;
  readonly layer: string;
  readonly title: string;
  readonly body: string;
  readonly tags: readonly string[];
}

/** A file that the index could not take in, after a rebuild, and why. */
export interface SiteMemoryProblem {
  readonly rel_path: string;
  readonly code: string;
  readonly reason: string;
}

type Both<T> = { readonly en: T; readonly el: T };

/** The rule that a yes to all commands like one would be. The kernel has judged it, and nothing is written yet. */
export interface AlwaysRule {
  /** Of the lines of the rule. */
  readonly sha256: string;
  readonly title: Both<string>;
  readonly rows: Both<readonly (readonly [name: string, text: string])[]>;
}

/** A yes to all commands like the one of a question (plan §6.2). It is a rule of the person, and only the person at this computer gives it. */
export interface AlwaysPort {
  /** The kind of the command of a question, in words, or null when a yes can be for one time only. */
  readonly kindOf: (approval: ApprovalQuestion["approval"], run: Run) => string | null;
  /** Throws an error whose words are for the person when there can be no such rule. */
  readonly draft: (approval: ApprovalQuestion["approval"], run: Run) => Promise<AlwaysRule>;
  /** From here on it counts. Null when the rule would be another one than the one with this digest, and then nothing is written. */
  readonly keep: (
    approval: ApprovalQuestion["approval"],
    run: Run,
    sha256: string,
  ) => Promise<AlwaysRule | null>;
}

export interface Ports {
  /** Without it a yes in the page is always for one time. */
  readonly always?: AlwaysPort;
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
  /** In which order a person reads these changes. The first question makes the index of the project, so it can take a while. */
  readonly order?: (
    run: Run,
    files: readonly FileChange[],
    signal: AbortSignal,
  ) => Promise<OrderView>;
  /** Only a person at a terminal may allow what this run asks for. A script can sign in here, because it can read a code. */
  readonly needsTerminal: (run: Run) => boolean;
  /** How the program is called in a terminal, for the lines that the page offers to copy. */
  readonly command: string;
  /** The commands of that program, out of its own list. Without it the page names none. */
  readonly commands?: readonly CommandLine[];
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
  /**
   * The numbers of the record for `/metrics`, or null while nobody could read any. Anybody at this computer asks for them without a session,
   * so it answers from one reading for a while and starts nothing. Without it the page has none of them.
   */
  readonly recorded?: () => Promise<RecordedNumbers | null>;
  /**
   * The owner's models as this computer sees them now: which server has which model in memory, and the last call of each. Anybody who
   * looks at the monitor asks for it; one reading serves them for two seconds. Without it the monitor has no models.
   */
  readonly modelsNow?: () => Promise<ModelsNow | null>;
  /** Continues a session with a new goal, as `begin` begins a run. Without it a message to a session answers unavailable. */
  readonly continueRun?: (wish: {
    readonly session_id: string;
    readonly goal: string;
    /** The mode of the task, when the person names one. Without it the conversation goes on in its own mode. */
    readonly mode?: MessageMode;
  }) => Promise<Begun>;
  /** What the requests of a task were for, over all of its runs. */
  readonly costsOf?: (run_id: string) => Promise<RunCosts>;
  /** Who works for a run, as `/helpers` lists them in the terminal. The page asks again and again while the run works. */
  readonly agentsOf?: (run_id: string) => Promise<RunAgents>;
  /**
   * The names that the person gives conversations, as `sessions name` gives them in the terminal. The lists and the head show them; the page
   * of this computer may change one, and a phone only reads. Without it the conversations have no name on the pages.
   */
  readonly names?: {
    readonly read: () => Promise<ReadonlyMap<string, string>>;
    /** Gives the conversation this name, and answers with the name as it is kept, or with the reason it is refused (too long, taken already). */
    readonly give: (
      session_id: string,
      words: string,
    ) => Promise<{ readonly name: string } | { readonly refused: string }>;
    readonly take: (session_id: string) => Promise<void>;
  };
  /** The conversations that the person has taken out of the lists (`sessions archive`), as the terminal leaves them out. Without it none is. */
  readonly archived?: () => Promise<ReadonlySet<string>>;
  /** The look of a fork, and the fork with the files of its turn. Without it a fork has the words only, and nobody says what it lacks. */
  readonly forks?: Forks;
  /** The way to a session that goes on. Without it those routes answer unavailable. */
  readonly talk?: Talk;
  /** The reading and the writing of the setup of the person (models, providers, persona). Without it those routes answer unavailable. */
  readonly site?: Site;
  /** A change of the harness, as a phone may show it. Without it a phone sends its owner to the computer. */
  readonly review?: ChangeReview;
}

/** One version of a change of the harness. */
export interface ChangeVersion {
  readonly candidate_id: string;
  readonly candidate_sha256: string;
  readonly baseline_sha256: string | null;
}

/**
 * What a surface away from the computer may show of a change that waits for its owner. The rules for the lines are the ones of the messenger
 * channel: all of them, or the reason why they are read at the computer.
 */
export interface ChangeReview {
  readonly present: (candidate_id: string) => Promise<
    | (ChangeVersion & {
        readonly artifact_id: string;
        readonly ring: string;
        readonly kind: { readonly en: string; readonly el: string };
        readonly regression: "passed" | "failed" | "open" | "not_needed" | null;
        readonly critic: "approve" | "reject" | null;
        readonly trial_cost_usd: number | null;
        readonly saving_30d_usd: number | null;
      })
    | null
  >;
  readonly diff: (candidate_id: string) => Promise<
    | {
        readonly kind: "lines";
        readonly version: ChangeVersion;
        readonly lines: readonly string[];
      }
    | { readonly kind: "not_shown"; readonly why: ChangeNotShown }
  >;
}

/** What a person says to a session beside its tasks. The same key is the same wish. */
export interface Talk {
  /**
   * Words for the run that works now. It reads them after its current tool call. False when the run had ended before it could read them:
   * then they wait for nobody.
   */
  readonly steer: (wish: {
    readonly session_id: string;
    readonly run_id: string;
    readonly text: string;
    readonly key: string;
  }) => Promise<boolean>;
  /** What was said to this run and waits still. After its end nobody reads it any more. */
  readonly unread: (of: {
    readonly session_id: string;
    readonly run_id: string;
  }) => Promise<readonly UnreadWords[]>;
  /** Takes words back. False when they are not in the line any more: a run has read them, or somebody else has taken them back. */
  readonly forget: (wish: {
    readonly session_id: string;
    readonly run_id: string;
    readonly message_id: string;
  }) => Promise<boolean>;
  /** The conversation is made shorter before the next request of the session: of the run that works, or else of the next one. */
  readonly compact: (wish: { readonly session_id: string; readonly key: string }) => Promise<void>;
}
