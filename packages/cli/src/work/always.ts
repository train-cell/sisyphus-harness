/**
 * "Always for commands like this" (plan §6.2, H12: similar questions are grouped into one). A yes that counts from now on is a rule of the person in
 * `config/rules.toml`, and nothing else: the kernel reads it, and everything stricter still counts, such as Ring 3, a path outside of the project
 * and what only a person may allow each time. Here it is only written, in the narrowest form that is still a kind. The kernel judges the file
 * before it counts, and the person sees the rule before they say yes.
 */
import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Refused, UsageError } from "../errors.ts";
import type { Language } from "../history/language.ts";
import { writePrivate } from "../private-file.ts";
import { type AlwaysWords, alwaysWordsOf } from "./always-words.ts";
import type { ToDecide } from "./approver.ts";
import { projectAt } from "./project.ts";
import { askRules, type RulesSaid } from "./rule-room.ts";

export const RULES_FILE = "config/rules.toml";
/** The names of the rules that are made here. A rule with another name is one that the person has written. */
const OURS = "always-";
const HEAD = 'version = 1\npolicy_version = "1.0.0"\n';

/** Commands that are alike. */
export interface Kind {
  readonly id: string;
  /** The words with which each of them begins. */
  readonly prefix: readonly string[];
  /** Whether other words may follow. Without it the prefix is the whole command. */
  readonly isOpen: boolean;
  /** With one of these options an open kind is another one. */
  readonly unless: readonly string[];
}

/** Programs whose second word is a job that the project has named. More words would be more jobs, so none may follow. */
const JOBS = ["make", "gmake", "just", "task", "rake"];
/** `run NAME` is a script that the project has named. */
const MANAGERS = ["npm", "pnpm", "yarn", "bun"];
/** Of these only the parts that build, test, look or tidy in the project. Everything else of them is asked about each time. */
const PARTS: ReadonlyMap<string, readonly string[]> = new Map([
  ["cargo", ["bench", "build", "check", "clippy", "doc", "fmt", "nextest", "run", "test"]],
  ["dotnet", ["build", "format", "test"]],
  ["git", ["add", "commit"]],
  ["go", ["build", "fmt", "test", "vet"]],
  ["mix", ["compile", "format", "test"]],
  ["ruff", ["check", "format"]],
  ["swift", ["build", "test"]],
]);
/**
 * Only behind these may other words follow, except with the options that stand here. They are few enough that all of them are known: the ones that take
 * other settings, write elsewhere, take in what git leaves out, or change more than one new commit. Every other program has some that load code or
 * start a program (`eslint -c`, `go test -exec`, `pytest -p`), each in a spelling of its own, so there the kind is exactly the command.
 */
const OPEN: ReadonlyMap<string, readonly string[]> = new Map([
  ["black", ["--config"]],
  ["cargo fmt", ["--config", "--config-path", "--manifest-path", "--print-config"]],
  [
    "git add",
    [
      "-f",
      "--force",
      "-e",
      "--edit",
      "-i",
      "--interactive",
      "-p",
      "--patch",
      "--pathspec-from-file",
    ],
  ],
  [
    "git commit",
    [
      ...["--amend", "--author", "-n", "--no-verify", "-c", "--reedit-message", "-C"],
      ...["--reuse-message", "-t", "--template", "-S", "--gpg-sign", "--pathspec-from-file"],
    ],
  ],
  ["ruff check", ["--config", "-o", "--output-file", "--cache-dir"]],
  ["ruff format", ["--config", "--cache-dir"]],
]);
/** Programs that only build, test, look or tidy. */
const TOOLS = [
  ...["biome", "black", "ctest", "eslint", "flake8", "isort", "jest", "mocha", "mypy", "prettier"],
  ...["pylint", "pyright", "pytest", "shellcheck", "sphinx-build", "stylelint", "tsc", "vitest"],
];
/** The same, as modules of Python. Not `mkdocs`: it also publishes. */
const MODULES = [
  ...["black", "build", "flake8", "isort", "mypy", "pylint", "pyright", "pytest", "ruff"],
  ...["sphinx", "unittest"],
];
/** With one of these such a program takes other settings, writes elsewhere or starts another program. Some programs write them with one dash. */
const NOT_WITH = [
  ...["--config", "--config-file", "--config-path", "--config-setting", "--configuration"],
  ...["--cwd", "--dir", "--exec", "--git-dir", "--manifest-path", "--node-options", "--out-dir"],
  ...["--output", "--output-dir", "--plugin", "--plugins", "--prefix", "--python-executable"],
  ...["--resolve-plugins-relative-to", "--rootdir", "--rulesdir", "--script-shell"],
  ...["--target-dir", "--template", "--toolexec", "--work-tree"],
];
/** The name of a job or of a script: no option, no path and no value for a variable. */
const NAMED = /^[\p{L}\p{N}][\p{L}\p{N}_.:-]*$/u;
const PLAIN = /[\p{L}\p{N}_./:=@%+,-]/u;
const ALL_PLAIN = new RegExp(`^(?:${PLAIN.source})+$`, "u");

/** The kind of a command, or null when no line could say what else such a rule would allow. It never guesses: in doubt there is none. */
export function kindOf(shell: string): Kind | null {
  const words = wordsOf(shell);
  if (words === null) return null;
  const [program = "", second = "", third = ""] = words;
  const isOther = (word: string) =>
    NOT_WITH.includes(word.replace(/^-*/, "--").split("=")[0] ?? "");
  if (words.some((word) => word.startsWith("-") && isOther(word))) return null;
  /** This command and no other one. Its words stand in the rule, so each has to be one that needs no quotes. */
  const exactly = (): Kind | null =>
    words.every((word) => ALL_PLAIN.test(word))
      ? { id: idOf(words, false), prefix: words, isOpen: false, unless: [] }
      : null;
  if (JOBS.includes(program))
    return words.length === 1 || (words.length === 2 && NAMED.test(second)) ? exactly() : null;
  if (MANAGERS.includes(program)) return second === "run" && NAMED.test(third) ? exactly() : null;
  if (program === "python3") return second === "-m" && MODULES.includes(third) ? exactly() : null;
  if (PARTS.get(program)?.includes(second) !== true && !TOOLS.includes(program)) return null;
  for (const length of [2, 1]) {
    const prefix = words.slice(0, length);
    const unless = OPEN.get(prefix.join(" "));
    if (unless !== undefined && words.length > length)
      return { id: idOf(prefix, true), prefix, isOpen: true, unless };
  }
  return exactly();
}

/** The words of one plain command. Null when a shell would do anything else with the text than to start one program with these words. */
function wordsOf(shell: string): string[] | null {
  const words: string[] = [];
  let open: string | null = null;
  for (let at = 0; at < shell.length; ) {
    const sign = shell[at] as string;
    if (sign === " ") {
      if (open !== null) words.push(open);
      open = null;
      at += 1;
    } else if (sign === "'" || sign === '"') {
      const end = shell.indexOf(sign, at + 1);
      const inside = shell.slice(at + 1, end);
      // Between double quotes a shell still puts something else in the place of these.
      if (end < 0 || /\p{Cc}/u.test(inside) || (sign === '"' && /[$`\\!]/.test(inside)))
        return null;
      open = (open ?? "") + inside;
      at = end + 1;
    } else if (PLAIN.test(sign)) {
      open = (open ?? "") + sign;
      at += 1;
    } else return null;
  }
  if (open !== null) words.push(open);
  // The first word of `A=b make` is no program.
  return words.length === 0 || !/^[a-z][a-z0-9-]*$/.test(words[0] as string) ? null : words;
}

/** A short name that says what the rule is about. One that cannot say all of it in these letters has a part of the digest. */
function idOf(prefix: readonly string[], isOpen: boolean): string {
  const said = prefix.join(" ");
  const name = said
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40);
  const isWhole = name.replaceAll("-", " ") === said;
  const digest = createHash("sha256").update(said).digest("hex").slice(0, 8);
  return [`${OURS}${name}`, ...(isWhole ? [] : [digest]), ...(isOpen ? ["and-more"] : [])].join(
    "-",
  );
}

const said = ({ prefix, isOpen }: Kind): string => `${prefix.join(" ")}${isOpen ? " …" : ""}`;
/** As the person reads it. */
export const kindText = (kind: Kind): string => `"${said(kind)}"`;

/** The lines of the rule. Its examples are the words of the kind and nothing of the command itself, which can have words that belong nowhere else. */
export function ruleOf({ id, prefix, isOpen, unless }: Kind, day: string): string {
  const text = (value: unknown) => JSON.stringify(value);
  const whole = prefix.join(" ");
  const list = (values: readonly string[]) => `[${values.map(text).join(", ")}]`;
  return [
    "[[command]]",
    `id = ${text(id)}`,
    'decision = "allow"',
    `prefix = ${list(prefix)}`,
    isOpen ? `unless = ${list(unless)}` : `most_words = ${prefix.length}`,
    `reason = ${text(`You said on ${day} that this is always allowed.`)}`,
    `match = ${list(isOpen ? [whole, `${whole} x`] : [whole])}`,
    `not_match = ${list([isOpen ? `${whole} ${unless[0]} x` : `${whole} x`])}`,
    "",
  ].join("\n");
}

/** One of the rules that are made here, with the empty line before it. It is only as long as its lines have the form in which they were written. */
const blockOf = (id: string): RegExp =>
  new RegExp(`\\n?\\[\\[command\\]\\]\\nid = "${id}"\\n(?:[a-z_]+ = .*(?:\\n|$))*`);

export interface RulePlace {
  readonly appHome: string;
  readonly env: Readonly<Record<string, string | undefined>>;
  /** The folder in which the command would run. */
  readonly folder: string;
  readonly language: Language | undefined;
  readonly signal: AbortSignal;
}

/** The file of the person as it would be, judged by the kernel. Nothing is written yet. */
export interface Draft {
  readonly id: string;
  /** The kind in the words of the person. Empty for a rule that goes away. */
  readonly kind: string;
  /** What is asked before it counts, in the language of whoever is asked. */
  readonly asked: (language: Language | undefined) => ToDecide;
  /** Of the lines of the rule: a yes is for exactly the ones that were shown. */
  readonly sha256: string;
  readonly before: string | null;
  readonly after: string;
}

const ownText = (appHome: string): Promise<string | null> =>
  readFile(join(appHome, RULES_FILE), "utf8").catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return null;
    throw error;
  });

/** What always would mean for this command. It throws the reason when it cannot be. */
export async function draftRule(place: RulePlace, shell: string): Promise<Draft> {
  const words = alwaysWordsOf(place.language);
  const refuse = (why: string): never => {
    throw new Refused("ERR_DENIED", words.cannot(why));
  };
  const kind = kindOf(shell);
  if (kind === null) return refuse(words.noKind);
  const before = await ownText(place.appHome);
  // A file that is wrong is not made longer: every command is refused as long as it counts, and its own problem has to be read first.
  const file = before === null ? null : join(place.appHome, RULES_FILE);
  const now = await judge(place, file, shell);
  if (now.problem !== null) return refuse(now.problem);
  if (now.verdicts[0]?.verdict === "allow") return refuse(words.isAllowed(now.verdicts[0].rule_id));
  const block = ruleOf(kind, new Date().toISOString().slice(0, 10));
  const kept = (before ?? HEAD).replace(blockOf(kind.id), "");
  const after = `${kept.replace(/\n*$/, "\n")}\n${block}`;
  const then = await judgeText(place, after, shell);
  if (then.problem !== null) return refuse(then.problem);
  const [verdict] = then.verdicts;
  if (verdict?.verdict !== "allow" || verdict.rule_id !== kind.id)
    return refuse(
      verdict === undefined ? words.stillAsks : `${words.stillAsks} (${verdict.reason})`,
    );
  const named = kindText(kind);
  return {
    ...{ id: kind.id, kind: named, before, after },
    sha256: createHash("sha256").update(block).digest("hex"),
    asked: (language) => {
      const said = alwaysWordsOf(language);
      return { title: said.question, rows: rowsOf(kind, block, said) };
    },
  };
}

const rowsOf = (kind: Kind, block: string, words: AlwaysWords): ToDecide["rows"] => [
  [
    words.kind,
    kind.isOpen
      ? words.andMore(kindText(kind), kind.unless.join(", "))
      : words.exactly(kindText(kind)),
  ],
  [words.where, words.everywhere],
  [words.how, words.asBefore],
  [words.rule, `${RULES_FILE}\n${block.trimEnd()}`],
  [words.back, words.takenBackBy(kind.id)],
];

/** What the kernel says about a file of rules, and with it about a command. Its rights and whether it is a link are a part of that. */
async function judge(place: RulePlace, file: string | null, shell: string): Promise<RulesSaid> {
  const { env, folder, signal } = place;
  const project = await projectAt(folder, env);
  return askRules({ file, project, mode: "accept_edits", commands: [shell], env, signal });
}

/** The same about a text that is not there yet. */
async function judgeText(place: RulePlace, text: string, shell: string): Promise<RulesSaid> {
  const room = await mkdtemp(join(tmpdir(), "always-"));
  try {
    const file = join(room, "rules.toml");
    await writeFile(file, text, { mode: 0o600 });
    return await judge(place, file, shell);
  } finally {
    await rm(room, { recursive: true, force: true });
  }
}

/** From here on it counts, for every run. Refused when the file is another one than the person has seen the rule for. */
export async function keepDraft(
  { appHome, language }: Pick<RulePlace, "appHome" | "language">,
  { before, after }: Pick<Draft, "before" | "after">,
): Promise<void> {
  if ((await ownText(appHome)) !== before)
    throw new Refused("ERR_CONFLICT", alwaysWordsOf(language).otherFile);
  await writePrivate(join(appHome, RULES_FILE), after);
}

/** Takes one of the rules back that were made here. One that the person has written themselves is only theirs to change. */
export async function withdrawRule(place: RulePlace, id: string): Promise<void> {
  const words = alwaysWordsOf(place.language);
  const before = await ownText(place.appHome);
  if (before === null || !new RegExp(`^\\s*id\\s*=\\s*["']${literal(id)}["']`, "m").test(before))
    throw new UsageError(words.unknown(id));
  const file = join(place.appHome, RULES_FILE);
  const found = id.startsWith(OURS) ? blockOf(literal(id)).exec(before) : null;
  if (found === null) throw new UsageError(words.byHand(id, file));
  const after = before.slice(0, found.index) + before.slice(found.index + found[0].length);
  const { problem } = await judgeText(place, after, "true");
  // Somebody has written into its lines, so nobody knows where it ends.
  if (problem !== null) throw new UsageError(words.byHand(id, file));
  await keepDraft(place, { before, after });
}

const literal = (text: string): string => text.replace(/[^a-z0-9-]/gi, "\\$&");
export const isOurs = (id: string): boolean => id.startsWith(OURS);

export interface OwnRule {
  readonly id: string;
  readonly decision: string;
  readonly about: "command" | "path" | "tool";
  readonly reason: string;
}

/** The names of the rules, read line by line. The kernel has read the file: this only lists what stands there in the usual form. */
export function rulesIn(text: string): OwnRule[] {
  return text
    .split(/^\s*\[\[(?=(?:command|path|tool)\]\])/m)
    .slice(1)
    .map((part) => {
      const value = (name: string) =>
        new RegExp(`^\\s*${name}\\s*=\\s*"((?:[^"\\\\]|\\\\.)*)"`, "m").exec(part)?.[1] ?? "?";
      return {
        ...{ id: value("id"), decision: value("decision"), reason: value("reason") },
        about: (/^\w+/.exec(part)?.[0] ?? "command") as OwnRule["about"],
      };
    });
}

/** The rules of the person as they stand in their file. */
export const ownRules = async (appHome: string): Promise<readonly OwnRule[]> =>
  rulesIn((await ownText(appHome)) ?? "");
