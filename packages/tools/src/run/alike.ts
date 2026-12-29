/**
 * Which calls of one answer are asked about together (plan §6.2, point 4, D291): those that a yes would say the same thing about. Whatever a rule
 * could tell apart, another program, folder, host or right, stands alone, and in doubt a call does too. The person still sees each of them whole, and
 * the kernel keeps an approval of its own for each, bound to exactly that action.
 */
import { createHash } from "node:crypto";
import { dirname } from "node:path";
import type { ApprovalQuestion } from "@harness/protocol";
import type { ActionRequest } from "../tool.ts";
import type { Question } from "./approver.ts";
import { plainWords } from "./plain-words.ts";

/** So many questions can be read as one. The next ones are another question. */
export const MOST_TOGETHER = 10;

/** They start what another word names, or reach a host that is written like any other word, so one yes would not say the same about two of them. */
const ALONE: ReadonlySet<string> = new Set([
  ...[
    "command",
    "doas",
    "env",
    "eval",
    "exec",
    "nice",
    "nohup",
    "sudo",
    "time",
    "timeout",
    "xargs",
  ],
  ...["dig", "ftp", "host", "mosh", "nc", "ncat", "netcat", "nmap", "nslookup", "ping", "rsync"],
  ...["scp", "sftp", "ssh", "telnet", "traceroute", "whois"],
]);
/** What they run is the word after them. */
const RUNNERS: ReadonlySet<string> = new Set([
  ...["bash", "bun", "bunx", "dash", "deno", "fish", "node", "npx", "perl", "php", "python"],
  ...["python3", "ruby", "sh", "tsx", "uvx", "zsh"],
]);
const FETCHERS: ReadonlySet<string> = new Set(["aria2c", "curl", "http", "https", "wget", "xh"]);
/** Parts of `git` that speak with another place or change its settings. */
const FAR_GIT: ReadonlySet<string> = new Set([
  ...["clone", "config", "fetch", "ls-remote", "pull", "push", "remote", "submodule"],
]);

/** The job of a program, such as `add` in `git add`. */
const JOB = /^[a-z][a-z0-9-]*$/;
const ADDRESS = /^[a-z][a-z0-9+.-]*:\/\//i;
/** `user@host`, `host:path` and `host:80`. */
const HOST = /^(?:[^\s@/:]+@)?([\p{L}\p{N}_.-]+):|^[^\s@/:]+@([\p{L}\p{N}_.-]+)/u;
/** A name that could be one of a host: nobody can tell it from a file. */
const DOTTED = /^[\p{L}\p{N}-]+(?:\.[\p{L}\p{N}-]+)+(?:[/:]|$)/u;
const OUTSIDE = /^[/~]|(?:^|\/)\.\.(?:\/|$)/;

/** What two requests have in common when they are alike, as one text. Null: this one is asked about alone. */
export function actKey({ command, paths, ...rest }: ActionRequest): string | null {
  const about = command === undefined ? folderOf(paths ?? []) : programOf(command);
  if (about === null) return null;
  const others = Object.entries(rest).sort(([a], [b]) => (a < b ? -1 : 1));
  return JSON.stringify([others, about]);
}

/** Files that lie in one folder. */
function folderOf(paths: readonly string[]): string | null {
  const folders = new Set(paths.map((path) => dirname(path)));
  const [only] = folders;
  return folders.size === 1 && only !== undefined ? only : null;
}

function programOf({ argv, shell }: NonNullable<ActionRequest["command"]>): string[] | null {
  const words = shell === undefined ? (argv ?? null) : plainWords(shell);
  const [program = "", second = ""] = words ?? [];
  if (words === null || program === "" || program.includes("=") || ALONE.has(program)) return null;
  const isRunner = RUNNERS.has(program);
  // `python3 -c` has a whole program in its next word.
  if (isRunner && (second === "" || second.startsWith("-"))) return null;
  if (program === "git" && (!JOB.test(second) || FAR_GIT.has(second))) return null;
  const hosts = new Set<string>();
  for (const word of words.slice(1)) {
    const value = word.startsWith("-") ? word.slice(word.indexOf("=") + 1) : word;
    if (OUTSIDE.test(value)) return null;
    if (ADDRESS.test(value)) {
      if (!URL.canParse(value)) return null;
      hosts.add(new URL(value).host);
      continue;
    }
    const [, before, after] = HOST.exec(value) ?? [];
    const named = before ?? after;
    if (named !== undefined) hosts.add(named);
    else if (FETCHERS.has(program) && DOTTED.test(value)) return null;
  }
  if (FETCHERS.has(program) && hosts.size === 0) return null;
  return [program, isRunner || JOB.test(second) ? second : "", ...[...hosts].sort()];
}

/** Whether another question could be like this one at all. */
export const canHaveAlike = (question: Question): boolean => keyOf(question) !== null;

/** Whether one yes would say the same about both. */
export const areAlike = (one: Question, other: Question): boolean =>
  canHaveAlike(one) && keyOf(one) === keyOf(other);

function keyOf(question: Question): string | null {
  const { request, tool, reason, answeredBy, ring, inKernel, wallMs, background, byHook, files } =
    question;
  // A yes that only this program knows is bound to nothing, so such questions stay apart.
  const isKept = inKernel || files !== undefined;
  const key = request === null || !isKept || byHook === true ? null : actKey(request);
  return (
    key &&
    JSON.stringify([
      key,
      tool,
      reason,
      answeredBy,
      ring,
      inKernel,
      wallMs ?? null,
      background === true,
    ])
  );
}

/** Whether they are about a file together. The second one would then be about what the first one leaves. */
export const shareFile = (one: Question, other: Question): boolean =>
  (one.files?.paths ?? []).some((path) => other.files?.paths.includes(path) === true);

type Approval = Pick<ApprovalQuestion["approval"], "run_id" | "kind" | "scopes" | "payload">;

/**
 * The same for questions as the kernel keeps them: those with one mark belong together on a surface that reads them there. They are open at the same time
 * only when one answer of the model has brought them. Null: this one stands alone.
 */
export function togetherIn({ run_id, kind, scopes, payload }: Approval): string | null {
  const { request, wall_ms, background, server, place } = payload as {
    readonly request?: ActionRequest;
    readonly wall_ms?: number;
    readonly background?: boolean;
    readonly server?: unknown;
    readonly place?: unknown;
  };
  if (run_id === undefined || request === undefined) return null;
  if (server !== undefined || place !== undefined) return null;
  const key = actKey(request);
  if (key === null) return null;
  const all = [run_id, kind, scopes, key, wall_ms ?? null, background === true];
  return createHash("sha256").update(JSON.stringify(all)).digest("hex").slice(0, 16);
}
