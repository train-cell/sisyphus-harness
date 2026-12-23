/**
 * Credentials in the files of other programs (plan §7.7: never imported). Some have a form of their own, and some stand
 * behind a word like `token`. A made-up example in a document costs nothing when it is taken out, a real one that stays does.
 */
import { byForm } from "@harness/tools";

const WORD = `(?:api[_-]?key|access[_-]?key|private[_-]?key|secret|passw(?:or)?d|passphrase|token|credentials?|κωδικ(?:ός|ο))`;
/** `name = "value"`, `"name": "value"`, `NAME=value`. The value ends at a space, a quote or a comma. */
const ASSIGNED = new RegExp(
  String.raw`(${WORD}[\w-]{0,40}["'\x60]?\s*(?:=>|:=|[:=])\s*["'\x60]?)([^\s"'\x60,;<>{}$()\[\]]{8,})`,
  "giu",
);
/** A password before the host of an address. */
const IN_ADDRESS = /\b([a-z][a-z0-9+.-]{1,20}:\/\/[^\s/:@"'`<>{}$]*:)([^\s/@"'`<>{}$]{3,})(?=@)/gi;
const OTHERS =
  /\b(?:AGE-SECRET-KEY-1[0-9A-Z]{50,}|xapp-[A-Za-z0-9-]{10,}|(?:gsk_|xai-)[A-Za-z0-9]{40,}|GOCSPX-[A-Za-z0-9_-]{20,}|[rs]k_live_[A-Za-z0-9]{20,}|\d{8,10}:AA[A-Za-z0-9_-]{32,34})|hooks\.slack\.com\/services\/[\w/]{20,}|discord(?:app)?\.com\/api\/webhooks\/\d{15,}\/[\w-]{40,}/g;
const KEY_BLOCK =
  /-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY-----[\s\S]*?(?:-----END (?:[A-Z0-9]+ )*PRIVATE KEY-----|$)/g;
const REMOVED = "[credential removed]";

export interface Clean {
  readonly text: string;
  /** The lines, counted from 1, from which something was taken out. */
  readonly lines: readonly number[];
}

export function withoutCredentials(text: string): Clean {
  const clean = cleaned(text);
  if (clean === text) return { text, lines: [] };
  // A key with several lines becomes one. For the numbers of the lines it keeps its height.
  const keepsHeight = text.replace(
    KEY_BLOCK,
    (all) => `${byForm(all)}${"\n".repeat(all.split("\n").length - 1)}`,
  );
  const old = text.split("\n");
  const lines = cleaned(keepsHeight)
    .split("\n")
    .flatMap((line, index) =>
      line !== old[index] && line.includes(" removed]") ? [index + 1] : [],
    );
  return { text: clean, lines };
}

const cleaned = (text: string): string =>
  byForm(text)
    .replace(OTHERS, REMOVED)
    .replace(IN_ADDRESS, `$1${REMOVED}`)
    .replace(ASSIGNED, (all, before: string, value: string) =>
      isExample(value) ? all : before + REMOVED,
    );

/** Words that every reader understands as a place for a value, and names of variables, files and functions. */
function isExample(value: string): boolean {
  if (
    /^(?:x+|\*+|\.+|0+|(?:your|my|example|changeme|replace|dummy|test|fake|placeholder)[\w.-]*)$/i.test(
      value,
    )
  )
    return true;
  const isMixed = /\p{L}/u.test(value) && /\d/.test(value);
  return !isMixed && /^[\p{L}_.\-/:]+$/u.test(value);
}

/** Whether something was taken out of this text. */
export const hasGap = (text: string): boolean =>
  /\[(?:private key|key|token|credential) removed\]/.test(text);

const PRIVATE_NAMES: readonly RegExp[] = [
  /^(?:[\w-]+)?\.env(?:\.(?!example$|sample$|template$).+)?$/i,
  /^\.(?:envrc|netrc|npmrc|pypirc|pgpass|htpasswd|git-credentials)$/i,
  /^(?:credentials?|secrets?|service-account[\w-]*)(?:\.(?:json|ya?ml|toml|ini|env|txt))?$/i,
  /^auth\.json$/i,
  /^id_(?:rsa|dsa|ecdsa|ed25519)(?:_sk)?(?:\.(?!pub$).+)?$/i,
  /\.(?:pem|p8|p12|pfx|ppk|jks|keystore|key|kdbx)$/i,
];
/** Folders in which other programs keep keys. */
const PRIVATE_FOLDER = /(?:^|\/)\.(?:ssh|aws|gnupg|kube|azure|docker)\//i;

/** Files that hold nothing but credentials. */
export const isPrivateFile = (path: string): boolean => {
  const name = path.slice(path.lastIndexOf("/") + 1);
  return PRIVATE_FOLDER.test(path) || PRIVATE_NAMES.some((form) => form.test(name));
};
