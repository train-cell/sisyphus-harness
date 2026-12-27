/**
 * Credentials in the files of other programs (plan §7.7: never imported). Some have a form of their own, and some stand
 * behind a word like `token`. A made-up example in a document costs nothing when it is taken out, a real one that stays does.
 */
import { byForm } from "@harness/tools";

/** Greek words with either form of the accent, or none, and in capitals. */
const GREEK = String.raw`κωδικ[οό]\u0301?[ςιίυύ]?\u0301?|συνθηματικ[οό]\u0301?|κλειδ[ιί]\u0301?`;
const PASSWORD = String.raw`passw(?:or)?d|passphrase|passcode|(?<![\p{L}\d])(?:pass|pwd|pw|pat)(?!\p{L})|${GREEK}`;
const WORD = String.raw`(?:(?:api|access|private)[ _-]?key|secret|token|credentials?|${PASSWORD})[\w-]{0,40}`;
/** It ends at a space, a quote, a bracket or a comma. A name of a variable stands in its place and is none. */
const VALUE = String.raw`((?!\$[\w({])[^\s"'\x60“”«»,;<>(){}\[\]|]{4,})`;
const MARKS = String.raw`["'\x60*_]{0,3}`;
/** `name = "value"`, `"name": "value"`, `NAME=value`, `**Name for this:** value`. A value on the next line stands further in. */
const ASSIGNED = new RegExp(
  String.raw`(${WORD}(?:[ \t]+[\p{L}\p{M}\d]{1,20}){0,4}${MARKS}[ \t]*(?:=>|:=|[:=：](?:[ \t]*[|>][+-]?(?=\s))?)${MARKS}[ \t]*(?:\r?\n[ \t]+)?["'\x60“«]{0,3})${VALUE}`,
  "giu",
);
/** Places where a value is less certain, so it also has to look like one: the word, or the sign, and the value after it. */
const BESIDE = [
  String.raw`${WORD}${MARKS}[ \t]+(?:is|είναι|ειναι)[ \t]+${MARKS}`,
  String.raw`\|[ \t]*${MARKS}${WORD}${MARKS}[ \t]*\|[ \t]*${MARKS}`,
  `<${WORD}>`,
  String.raw`(?<![\w-])--?(?:[\w-]{1,30}-)?${WORD}[ \t]+["']?`,
  String.raw`\blogin\s+\S{1,200}\s+password\s+`,
  String.raw`(?<![\w-])(?:-u|--user)[ \t=]+["']?[^\s:"']{1,100}:`,
].map((before) => new RegExp(`(${before})${VALUE}`, "giu"));
/** A key in the query of an address. */
const IN_QUERY = /([?&](?:key|sig|signature|auth|k)=)([^\s"'\x60<>&#]{8,})/gi;
const IS_PASSWORD = new RegExp(PASSWORD, "iu");
/** A password before the host of an address, or a key in the place of its user. */
const IN_ADDRESS = /\b([a-z][a-z0-9+.-]{1,20}:\/\/[^\s/:@"'`<>{}$]*:)([^\s/@"'`<>{}$]{3,})(?=@)/gi;
const AS_USER = /(:\/\/)([\w.-]{12,})(?=@)/g;
const OTHERS =
  /\b(?:AGE-SECRET-KEY-1[0-9A-Z]{50,}|xapp-[A-Za-z0-9-]{10,}|(?:gsk_|xai-)[A-Za-z0-9]{40,}|GOCSPX-[A-Za-z0-9_-]{20,}|[rs]k_live_[A-Za-z0-9]{20,}|\d{8,10}:AA[A-Za-z0-9_-]{32,34})|hooks\.slack\.com\/services\/[\w/]{20,}|discord(?:app)?\.com\/api\/webhooks\/\d{15,}\/[\w-]{40,}/g;
const KEY_BLOCK =
  /-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY(?: BLOCK)?-----[\s\S]*?(?:-----END (?:[A-Z0-9]+ )*PRIVATE KEY(?: BLOCK)?-----|$)/g;
const KEY_REMOVED = "[private key removed]";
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
    (all) => `${KEY_REMOVED}${"\n".repeat(all.split("\n").length - 1)}`,
  );
  const old = text.split("\n");
  const lines = cleaned(keepsHeight)
    .split("\n")
    .flatMap((line, index) =>
      line !== old[index] && line.includes(" removed]") ? [index + 1] : [],
    );
  return { text: clean, lines };
}

function cleaned(text: string): string {
  let clean = byForm(text.replace(KEY_BLOCK, KEY_REMOVED))
    .replace(OTHERS, REMOVED)
    .replace(IN_ADDRESS, `$1${REMOVED}`)
    .replace(AS_USER, (all, before: string, value: string) =>
      looksMade(value) ? before + REMOVED : all,
    )
    .replace(ASSIGNED, (all, before: string, value: string, at: number, whole: string) => {
      const isShort = value.length < 8 && !IS_PASSWORD.test(before);
      // `token = tokenOf2(text)` calls a function.
      const isCall = whole[at + all.length] === "(";
      return isShort || isCall || isExample(value) ? all : before + REMOVED;
    });
  for (const form of [...BESIDE, IN_QUERY])
    clean = clean.replace(form, (all, before: string, value: string) =>
      looksMade(value) ? before + REMOVED : all,
    );
  return clean;
}

const isMixed = (value: string): boolean => /\p{L}/u.test(value) && /\d/.test(value);
const looksMade = (value: string): boolean =>
  value.length >= 8 && isMixed(value) && !isExample(value);

/**
 * Whether a run of letters and digits in this text looks like one that a program has made: capitals, small letters and digits that change
 * places all the time. Names that people give change seldom, and the ID of a commit has no capitals.
 */
export const looksRandom = (text: string): boolean =>
  (text.match(/[A-Za-z0-9]{16,}/g) ?? []).some((part) => {
    const runs = part.match(/[A-Z]+|[a-z]+|\d+/g) ?? [];
    return (
      /[A-Z]/.test(part) && /[a-z]/.test(part) && /\d/.test(part) && runs.length > part.length * 0.4
    );
  });

/** Words that every reader understands as a place for a value, and names of variables, files and functions. */
function isExample(value: string): boolean {
  return (
    // Also a color: `--status-pass: #11673c`.
    /^(?:x+|\*+|\.+|0+|#[0-9a-f]{3,8})$/i.test(value) ||
    /^(?:your|my|example|changeme|replace|dummy|test|fake|placeholder)(?:[-_.][\w.-]*|\p{L}*\d{0,4})$/iu.test(
      value,
    ) ||
    (!isMixed(value) && /^[\p{L}\p{M}_.\-/:]+$/u.test(value))
  );
}

/** Whether something was taken out of this text. */
export const hasGap = (text: string): boolean =>
  /\[(?:private key|key|token|credential) removed\]/.test(text);

const PRIVATE_NAMES: readonly RegExp[] = [
  /^(?:[\w-]+)?\.env(?:\.(?!example$|sample$|template$).+)?$/i,
  /^\.(?:envrc|netrc|npmrc|pypirc|pgpass|htpasswd|git-credentials)$/i,
  /^(?:credentials?|secrets?|service-account[\w-]*)(?:\.(?:json|ya?ml|toml|ini|env|txt))?$/i,
  /^auth\.json$/i,
  // A word for a token or a password names a file of data only: a file of code with the word (`tokens.css`, `password-field.tsx`) is read.
  /^(?:tokens?|passwords?|passwd)(?:\.(?:json|ya?ml|toml|ini|env|txt|csv|conf|cfg|properties))?$/i,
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
