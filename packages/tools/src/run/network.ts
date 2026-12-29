/**
 * The network that no command of a run has, also after a yes (plan §6.2). Whoever is asked about `npm install` has to know that before the answer, and
 * whoever reads how it failed has to know that nothing in the project is wrong. Nothing is decided here: it is only said, on every surface from this one
 * place, and a command that cannot be read here for certain is asked about without a word more.
 */
import { basename } from "node:path";
import { commandsOf } from "../core/git-commit.ts";
import type { ActionRequest } from "../tool.ts";

/** `none`: the command cannot do its work. `no_server`: git, and only its settings know whether it means a folder of this computer. */
export type NoNetwork = "none" | "no_server";

/** For the person, below a command that has failed for it. */
export const NO_NETWORK =
  "a command has no network here, also after a yes. Type it in your own terminal";

/** They start what the words after them name. */
const BEFORE: ReadonlySet<string> = new Set([
  ...["builtin", "command", "do", "elif", "else", "env", "exec", "if", "nice", "nohup", "sudo"],
  ...["then", "time", "timeout", "until", "while", "xargs"],
]);
const SHELLS: ReadonlySet<string> = new Set(["bash", "dash", "sh", "zsh"]);
/** So many shells in a shell are looked into. */
const MOST_DEEP = 3;

/** Without a network they have nothing to do. */
const ALWAYS: ReadonlySet<string> = new Set(["curl", "gh", "scp", "ssh", "uvx", "wget"]);
const OF_JS: ReadonlySet<string> = new Set([
  ...["add", "audit", "ci", "create", "dlx", "fetch", "i", "info", "install", "outdated"],
  ...["publish", "search", "up", "update", "upgrade", "view"],
]);
const OF_PIP: ReadonlySet<string> = new Set(["download", "install"]);
/** The jobs of a program that fetch something. A map, because a command can have any name. */
const JOBS: ReadonlyMap<string, ReadonlySet<string>> = new Map([
  ...["bun", "npm", "pnpm", "yarn"].map((name) => [name, OF_JS] as const),
  ...["pip", "pip3"].map((name) => [name, OF_PIP] as const),
  ["cargo", new Set(["add", "fetch", "install", "publish", "search", "update"])],
  ["brew", new Set(["bundle", "fetch", "install", "reinstall", "tap", "update", "upgrade"])],
  ["uv", new Set(["add", "lock", "publish", "sync"])],
]);
/** Parts of `uv` with jobs of their own. */
const IN_UV: ReadonlySet<string> = new Set(["pip", "python", "tool"]);
const OF_UV: ReadonlySet<string> = new Set([
  ...["compile", "download", "install", "run", "sync", "upgrade"],
]);
const OF_GIT: ReadonlySet<string> = new Set(["clone", "fetch", "ls-remote", "pull", "push"]);

/** The word behind one of these belongs to it. */
const WITH_VALUE: ReadonlySet<string> = new Set([
  ...["-C", "-b", "-c", "-j", "-o", "--branch", "--cwd", "--depth", "--dir", "--directory"],
  ...["--filter", "--git-dir", "--jobs", "--manifest-path", "--origin", "--prefix", "--project"],
  "--work-tree",
]);
const HELP = /^(?:--version|--help|-h|-V)$/u;
/** Whoever writes one of these wants no network, or names a file of this computer. */
const HERE = /^(?:--offline$|--no-index$|file:)/iu;
/** `https://host/…`, `host:path` and `user@host:path`. */
const FAR = /^(?:[a-z][a-z0-9+.-]*:\/\/|[^/:]+:)/iu;

/** What a question of the kernel, or of a hook, says of the network of its command. Null: nothing. */
export function networkAsked({
  request,
  server,
}: {
  readonly request?: unknown;
  readonly server?: unknown;
}): NoNetwork | null {
  const { permission, tool_class, command } = (request ?? {}) as Partial<ActionRequest>;
  // A program of a server and a place that the person has named start elsewhere, and their own words say what they can reach.
  const isHere = permission === "process_exec" && tool_class === "shell" && server === undefined;
  if (!isHere || command === undefined) return null;
  return command.shell === undefined ? ofWords(command.argv ?? [], 0) : ofText(command.shell, 0);
}

const ofText = (shell: string, deep: number): NoNetwork | null => {
  const found = (commandsOf(shell, true) ?? []).map((words) => ofWords(words, deep));
  return found.find((one) => one === "none") ?? found.find((one) => one !== null) ?? null;
};

function ofWords(all: readonly string[], deep: number): NoNetwork | null {
  const [first = "", ...rest] = started(all);
  const program = basename(first);
  if (SHELLS.has(program)) {
    const at = rest.findIndex((word) => /^-[a-z]*c$/u.test(word));
    const text = at < 0 ? undefined : rest[at + 1];
    return text !== undefined && deep < MOST_DEEP ? ofText(text, deep + 1) : null;
  }
  if (rest.some((word) => HERE.test(word)) || HELP.test(rest[0] ?? "")) return null;
  if (ALWAYS.has(program)) return rest.length === 0 ? null : "none";
  if (rest.some((word) => HELP.test(word))) return null;
  if (program === "git") return ofGit(plainOf(rest));
  return doesFetch(program, rest) ? "none" : null;
}

/** The words from the program on that really starts. */
function started(words: readonly string[]): readonly string[] {
  let hasBefore = false;
  for (let at = 0; at < words.length; at += 1) {
    const word = words[at] as string;
    if (/^\w+=/u.test(word)) continue;
    if (BEFORE.has(basename(word))) hasBefore = true;
    // An option of `env` or `sudo`, or a time.
    else if (hasBefore && /^-[un]$/u.test(word)) at += 1;
    else if (!hasBefore || !/^(?:-.*|\d+(?:\.\d+)?[smhd]?)$/u.test(word)) return words.slice(at);
  }
  return [];
}

/** The words that are no option, and no value of one. */
const plainOf = (words: readonly string[]): readonly string[] =>
  words.filter((word, at) => !/^[-+]/u.test(word) && !WITH_VALUE.has(words[at - 1] ?? ""));

function doesFetch(program: string, rest: readonly string[]): boolean {
  if (/^python[\d.]*$/u.test(program)) {
    const at = rest.indexOf("-m");
    return at >= 0 && rest[at + 1] === "pip" && doesFetch("pip", rest.slice(at + 2));
  }
  const [job, next = ""] = plainOf(rest);
  // It runs a program of the project when there is one. These words say that it is to come from elsewhere.
  if (program === "npx")
    return (
      rest.some((word) => /^(?:-y|--yes|-p|--package(?:=.*)?)$/u.test(word)) ||
      /^create-|.@./u.test(job ?? "")
    );
  if (program === "uv" && IN_UV.has(job ?? "")) return OF_UV.has(next);
  // `yarn` alone installs.
  if (job === undefined) return program === "yarn";
  return JOBS.get(program)?.has(job) === true;
}

function ofGit([job = "", place]: readonly string[]): NoNetwork | null {
  if (!OF_GIT.has(job)) return null;
  if (place === undefined) return "no_server";
  if (FAR.test(place)) return "none";
  const isFolder = /^[.~/]/u.test(place) || (job === "clone" && !place.includes("$"));
  return isFolder ? null : "no_server";
}

const LOST =
  /could not resolve (?:host|proxy)|\bENOTFOUND\b|\bEAI_AGAIN\b|network is unreachable|temporary failure in name resolution|nodename nor servname provided/iu;
/** A connection that the sandbox has refused. The same words stand beside a file that nobody may touch, and there they mean something else. */
const REFUSED =
  /\bconnect(?:x|ion)?\b[^\n]{0,200}(?:operation not permitted|\bEPERM\b)|(?:operation not permitted|\bEPERM\b)[^\n]{0,200}\bconnect(?:x|ion)?\b/iu;

/** Whether what a command has printed says that it found no network. It counts only for one that has failed: any other may quote such words. */
export const lacksNetwork = (printed: string): boolean =>
  LOST.test(printed) || REFUSED.test(printed);
