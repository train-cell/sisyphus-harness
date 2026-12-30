/**
 * What the sentences of the doctor are about, by the key of each one: its versions, places, names and numbers. The doctor writes its English
 * sentence out of them, and a page in another language writes its own. Both are checked against these types: a new sentence without words in
 * the other language does not compile. `null`: a sentence that is always the same.
 */
import type { AtOnce, ModelLevel } from "@harness/protocol";

interface Commands {
  /** The next step, as one types it in a terminal. */
  readonly commands: readonly string[];
}
interface Detail {
  /** The reason in the English words of the program that has found it, where nobody has its kind. */
  readonly detail: string;
}
type Whose = "app_folder" | "config_folder" | "file";
/** Why `config/code.json` does not count. `server`: which one of its list, counted from 1, or null for the file itself. */
export type CodeFileWhy =
  | { readonly kind: "config_link" | "link" | "folder" | "no_file" }
  | { readonly kind: "closed" | "no_utf8" | "no_json" }
  | { readonly kind: "foreign" | "others_change"; readonly whose: Whose }
  | { readonly kind: "too_long"; readonly kib: number }
  | { readonly kind: "no_object"; readonly server: number | null }
  | {
      readonly kind: "unknown_word" | "wrong_word";
      readonly word: string;
      readonly server: number | null;
    };
/** Why `config/network.json` does not count. */
export type NetworkWhy =
  | { readonly kind: "names" | "user_and_key" | "user" | "key_name" | "proxy" | "certificates" }
  | { readonly kind: `certificates_${"missing" | "others_change" | "too_large" | "none"}` }
  | { readonly kind: "unknown_word"; readonly word: string };
type Numbers = Pick<AtOnce, "runs" | "sandboxes" | "test_jobs" | "cron_jobs">;
type Level = Pick<ModelLevel, "level" | "reason" | "held_by">;
interface Known {
  readonly models: number;
  readonly providers: number;
}
/** A part of the app folder. Empty: the folder itself. */
interface Closed {
  readonly part: string;
  readonly place: string;
}
interface PartGone extends Commands {
  readonly part: string;
  /** How many more parts have something. */
  readonly others: number;
}
interface Proxy {
  readonly proxy: string;
  readonly has_certificates: boolean;
}

/** The sentences after which nobody has to do anything. */
export interface DoctorFine {
  "node.ok": { readonly version: string };
  "git.ok": { readonly version: string };
  "kernel.first_run": { readonly version: string };
  "kernel.answers": { readonly version: string; readonly protocol: string; readonly own: string };
  "sandbox.works": { readonly program: string };
  "programs.ok": null;
  "home.first_run": { readonly place: string };
  "home.private": { readonly place: string };
  "space.ok": { readonly gb: string };
  "measured.ok": { readonly at_once: Numbers; readonly days: number };
  "switches.off_first": null;
  "switches.on_off": { readonly changes: boolean; readonly parts: boolean };
  "own_parts.none": null;
  "own_parts.in_order": null;
  "network.password": Proxy;
  "network.proxy": Proxy & { readonly takes_names: boolean };
  "network.certificates": null;
  "models.chosen": Known & { readonly model: string };
  "ability.no_model": null;
  "ability.not_looked": Commands;
  "ability.measured": Level;
  "keys.none_needed": null;
  "keys.stored": { readonly keys: number };
}

/** The sentences that have a next step. Its key is the one of the sentence with `.next` behind it, and it is about the same values. */
export interface DoctorLacks {
  "node.too_old": { readonly version: string };
  "git.missing": null;
  "git.late": { readonly seconds: number };
  "kernel.not_built": Commands;
  "kernel.late": { readonly seconds: number };
  "kernel.not_start": { readonly place: string };
  "kernel.older": Commands & { readonly version: string };
  "sandbox.none": { readonly system: string };
  "sandbox.late": { readonly seconds: number };
  "sandbox.not_working": { readonly program: string; readonly system: string };
  "programs.hidden": Commands & { readonly programs: readonly string[] };
  "home.only_reads": Closed;
  "home.closed": Closed & Commands;
  "home.not_folder": { readonly place: string };
  "home.no_place": { readonly place: string; readonly above: string };
  "home.above_closed": Commands & { readonly place: string; readonly above: string };
  "home.open_to_others": Commands & { readonly place: string };
  "space.low": { readonly gb: string };
  /** Null: there is no kernel yet that could say the careful numbers. */
  "measured.none": Commands & { readonly at_once: Numbers | null };
  "measured.damaged": Commands & { readonly at_once: Numbers };
  "measured.old_system": Commands & { readonly at_once: Numbers };
  "measured.other_computer": Commands & { readonly at_once: Numbers };
  "measured.clock": Commands & { readonly at_once: Numbers };
  "measured.old": Commands & { readonly at_once: Numbers; readonly days: number };
  "switches.fault": { readonly fault: string };
  "own_parts.missing": PartGone;
  "own_parts.kept": PartGone;
  "own_parts.trouble": Detail & Omit<PartGone, "part"> & { readonly part: string | null };
  "code.wrong": { readonly why: CodeFileWhy };
  "code.folder": { readonly why: CodeFileWhy };
  "servers.npx": {
    readonly servers: readonly string[];
    readonly programs: readonly string[];
    readonly option: string;
  };
  /** Null when the file cannot be read at all: then only the detail says why. */
  "network.wrong": { readonly why: NetworkWhy } | (Detail & { readonly why: null });
  "network.key": Commands;
  "network.environment": { readonly variables: readonly string[] };
  "models.none_chosen": Commands & Known;
  "models.none": Commands;
  "models.no_server": Commands;
  "models.server_answers": Commands & {
    readonly servers: readonly {
      readonly port: number;
      readonly models: number;
      readonly needs_key: boolean;
    }[];
  };
  "ability.unmeasured": Commands;
  "ability.level": Commands & Level;
  "tokens.worth_it": Commands & { readonly times: number };
  "keys.none_stored": Commands;
  "keys.missing": Commands & {
    readonly keys: readonly { readonly name: string; readonly provider: string }[];
  };
}

type Say<Values> = [Values] extends [null] ? string : string | ((values: Values) => string);
/** The words of one language for all of them. */
export type DoctorWords = {
  readonly [Key in keyof DoctorFine]: Say<DoctorFine[Key]>;
} & {
  readonly [Key in keyof DoctorLacks]: Say<DoctorLacks[Key]>;
} & {
  readonly [Key in keyof DoctorLacks as `${Key}.next`]: Say<DoctorLacks[Key]>;
};
