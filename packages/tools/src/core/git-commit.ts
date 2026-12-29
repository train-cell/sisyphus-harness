/**
 * A plain `git add … && git commit -m …` (plan Appendix B, sandbox; D164). The sandbox keeps the data of git closed for every command, because
 * its settings and hooks name programs that git starts later. So such a command never runs: the harness makes the commit itself, after the same
 * question to a person that the kernel has for every `git commit`, and starts no program of the project for it. This file only reads the
 * command. What is not read here for certain is no plain commit.
 */
import type { Values } from "@harness/runtime";
import { ToolError } from "../errors.ts";
import type { KernelAccess } from "../kernel/access.ts";
import { oneLine } from "../text.ts";
import type { ActionRequest, CallContext, Outcome, Tool } from "../tool.ts";

/** `all`: every change of the project. `tracked`: what git knows. Else the places as they were written. */
export type Adds = "all" | "tracked" | readonly string[];

export interface CommitPlan {
  readonly adds: readonly Adds[];
  readonly message: string;
  /** The folder into which the command goes first (`cd`), as it was written. */
  readonly place: string | null;
  /** Commands of git around the commit that only look. Models write them by habit. They do not run. */
  readonly left: readonly string[];
}

/** What the commit will be. Nothing of it stands in the data of git before a yes. */
export interface CommitLook {
  readonly plan: CommitPlan;
  /** Where the places of the plan are counted from. */
  readonly folder: string;
  readonly branch: string;
  /** Null: the first commit of the project. */
  readonly head: string | null;
  /** What makes this question another one than the same question before: which move of the branch it is, or a mark of its own. */
  readonly mark: string;
  /** The digest of git over everything that the commit has. */
  readonly tree: string;
  readonly files: readonly { readonly how: string; readonly path: string }[];
  /** Where the files of the project lie whose content the commit has. Whoever reads the history afterwards reads them there. */
  readonly reads: readonly string[];
  readonly added: number;
  readonly removed: number;
  /** Programs of the project that a commit at the terminal starts afterwards, and this one does not. */
  readonly notStarted: readonly string[];
}

export interface CommitHands {
  /**
   * The folder of a command, counted from the project: `place` is where it goes from `folder`. Null: it does not belong to the repository of the
   * project, so the commit is none for these hands.
   */
  folderOf(place: string, folder: string | null, signal: AbortSignal): Promise<string | null>;
  /** Throws what stands against it, with nothing changed. */
  look(plan: CommitPlan, folder: string, signal: AbortSignal): Promise<CommitLook>;
  /** Makes exactly the commit of the look, or none. Gives its ID. */
  make(look: CommitLook, signal: AbortSignal): Promise<string>;
}

export const refusedCommit = (text: string): ToolError =>
  new ToolError("ERR_COMMIT_REFUSED", text, "none");

const ALONE =
  'the data of git is closed to commands, also after a yes. The harness makes a commit itself, when git add and git commit stand in a command of their own: git add FILE… && git commit -m "WORDS". Write the files with their names, without patterns, variables or anything else in the command';
const MOST_MESSAGE = 20_000;

/** Models give long words this way. The body is taken as it stands, as the shell does it for a quoted mark. */
const HEREDOC = /"\$\(cat <<-?\s*(['"])(\w+)\1\n([\s\S]*?)\n[ \t]*\2[ \t]*\n?[ \t]*\)"/gu;
/** A place holder that nobody can type: the sign is taken out of every command before. */
const HELD = "\u0001";

/** Lines that a program reads as its input. They are no commands. */
const INPUT = /<<-?[ \t]*(['"]?)(\w+)\1([^\n]*)\n(?:[\s\S]*?\n)??[ \t]*\2[ \t]*(?=\n|$)/gu;
/** Nobody reads a longer one through just for a look, which happens each time that a list of questions is shown. */
const MOST_LOOKED_AT = 4_000;

/**
 * The commands in it, each as the words that a shell would read. Null: there is something in it that only a shell knows. `isLook` is for whoever
 * decides nothing by it and only wants to know which programs it names: a pipe or a group begins a command then, too, and a variable stands as it
 * is written.
 */
export function commandsOf(command: string, isLook = false): string[][] | null {
  if (command.includes(HELD) || (isLook && command.length > MOST_LOOKED_AT)) return null;
  const held: string[] = [];
  const whole = command.replace(HEREDOC, (_all, _quote, _mark, body: string) => {
    held.push(body);
    return `${HELD}${held.length - 1}${HELD}`;
  });
  const text = isLook ? whole.replace(INPUT, "$3") : whole;
  const parts: string[][] = [[]];
  let word = null as string | null;
  const end = () => {
    if (word !== null) parts.at(-1)?.push(word);
    word = null;
  };
  for (let at = 0; at < text.length; at += 1) {
    const sign = text[at] as string;
    if (sign === " " || sign === "\t") end();
    else if (sign === ";" || sign === "\n") {
      end();
      parts.push([]);
    } else if (text.startsWith("&&", at)) {
      end();
      parts.push([]);
      at += 1;
    } else if (word === null && /^2>&1(?=[\s;&]|$)/u.test(text.slice(at))) at += 3;
    else if (sign === HELD) {
      const close = text.indexOf(HELD, at + 1);
      if (close < 0) return null;
      word = `${word ?? ""}${held[Number(text.slice(at + 1, close))]}`;
      at = close;
    } else if (sign === "'") {
      const close = text.indexOf("'", at + 1);
      const inside = text.slice(at + 1, close);
      // Here a shell takes the long words as they are typed and not what they stand for, and nobody who writes them so wants that.
      if (close < 0 || inside.includes(HELD)) return null;
      word = `${word ?? ""}${inside}`;
      at = close;
    } else if (sign === '"') {
      let inside = "";
      for (at += 1; text[at] !== '"'; at += 1) {
        const one = text[at];
        if (one === undefined || one === HELD) return null;
        if (!isLook && (one === "$" || one === "`")) return null;
        if (one === "\\" && /["\\$`\n]/u.test(text[at + 1] ?? "")) {
          at += 1;
          if (text[at] !== "\n") inside += text[at];
        } else inside += one;
      }
      word = `${word ?? ""}${inside}`;
    } else if (sign === "\\") {
      at += 1;
      // Behind it even a quote is a letter, so the long words that begin with one are none.
      if (text[at] === undefined || text[at] === HELD) return null;
      if (text[at] !== "\n") word = `${word ?? ""}${text[at]}`;
    } else if (!isLook && /[$`*?[\]{}~!#()<>|&\r]/u.test(sign)) return null;
    else if (isLook && /[`()<>|&\r]/u.test(sign)) {
      end();
      if (sign !== "<" && sign !== ">") parts.push([]);
    } else if (isLook && word === null && sign === "#") {
      const next = text.indexOf("\n", at);
      at = (next < 0 ? text.length : next) - 1;
    } else if (!isLook || word !== null || !/[{}!]/u.test(sign)) word = `${word ?? ""}${sign}`;
  }
  end();
  return parts.filter((words) => words.length > 0);
}

/** A command that begins with git and writes a commit, where a shell would begin one. */
const BEGINS = /(?:^|[;&|(\n])[ \t]*git[ \t]+(?:add|commit)(?=[\s;&|]|$)/u;
/** It works in another place, or makes a repository of its own: the sandbox and its rules decide about that as before. */
const ELSEWHERE =
  /(?:^|[;&|(\s])(?:cd|pushd|GIT_\w+=\S*|git[ \t]+(?:init|clone|-(?!-no-pager\s)\S+))(?=[\s;&|]|$)/u;
/** The way into one folder at the beginning. */
const WAY =
  /^\s*cd[ \t]+(?:'([^']+)'|"([^"$`\\]+)"|((?:\\.|[^\s'"$`*?[\]{}~!#()<>|&;\\])+))[ \t]*(?:&&|;|\n)/u;

/** Null: this is no commit for the harness. `why`: it is one that cannot be made in this form. */
export function plainCommit(
  command: string,
): { readonly plan: CommitPlan } | { readonly why: string; readonly place: string | null } | null {
  const way = WAY.exec(command);
  const place = way?.[1] ?? way?.[2] ?? way?.[3]?.replace(/\\(.)/gu, "$1") ?? null;
  const then = command.slice(way?.[0].length ?? 0);
  // Words in quotes are no command.
  const bare = then.replace(HEREDOC, "W").replace(/'[^']*'|"(?:[^"\\]|\\[\s\S])*"/gu, "W");
  if (!BEGINS.test(bare) || ELSEWHERE.test(bare) || place === "-") return null;
  const adds: Adds[] = [];
  const left: string[] = [];
  let message: string | null = null;
  for (const words of commandsOf(then) ?? [[]]) {
    const [program, ...said] = words;
    const [what, ...rest] = said[0] === "--no-pager" ? said.slice(1) : said;
    if (program === "git" && onlyLooks(what, rest)) {
      left.push(
        words.map((word) => (/^[\w./:=@%+,-]+$/u.test(word) ? word : quoted(word))).join(" "),
      );
      continue;
    }
    if (program !== "git" || (what !== "add" && what !== "commit") || message !== null)
      return { why: ALONE, place };
    const found = what === "add" ? addsOf(rest) : commitOf(rest);
    if ("why" in found) return { ...found, place };
    adds.push(...found.adds);
    message = found.message ?? null;
  }
  if (message === null)
    return {
      why: `git add alone changes nothing here. Put it into the same command as the commit: git add FILE… && git commit -m "WORDS"`,
      place,
    };
  return { plan: { adds, message, place, left } };
}

/** Options with which it writes a file, or says no with its end. Git takes the beginning of such a word for the whole. */
const MORE_THAN_A_LOOK =
  /^--(?:ou[a-z]*|q[a-z]*|exi[a-z]*(?:-[a-z]*)?|chec[a-z]*|no-ind[a-z]*)(?:=|$)/u;
/** One that writes a file, or on whose end the commit hangs, is more than a look. */
const onlyLooks = (what: string | undefined, options: readonly string[]): boolean =>
  ["status", "log", "diff", "show"].includes(what ?? "") &&
  !options.some((word) => MORE_THAN_A_LOOK.test(word));

type Read =
  { readonly adds: readonly Adds[]; readonly message?: string } | { readonly why: string };

const unknown = (option: string, what: string) => ({
  why: `${option} is no option of git ${what} that the harness knows. What rewrites the history or leaves a check of the project out is for the user, at their own terminal`,
});

function addsOf(words: readonly string[]): Read {
  const places: string[] = [];
  let whole: Adds | null = null;
  let isOver = false;
  for (const word of words) {
    if (isOver || !word.startsWith("-")) places.push(word);
    else if (word === "--") isOver = true;
    else if (word === "-A" || word === "--all") whole = "all";
    else if (word === "-u" || word === "--update") whole = "tracked";
    else if (word !== "-v" && word !== "--verbose") return unknown(word, "add");
  }
  if (places.includes("")) return { why: "one of the names after git add is empty" };
  if (places.length > 0) return { adds: [places] };
  return whole === null ? { why: "git add names no file" } : { adds: [whole] };
}

function commitOf(words: readonly string[]): Read {
  const said: string[] = [];
  let isAll = false;
  for (let at = 0; at < words.length; at += 1) {
    const word = words[at] as string;
    if (word === "--all") isAll = true;
    else if (word === "--quiet" || word === "--verbose") continue;
    else if (word.startsWith("--message=")) said.push(word.slice("--message=".length));
    else if (word === "--message" || /^-[aqv]*m$/u.test(word)) {
      if (word.startsWith("-a") || /^-[qv]*a/u.test(word)) isAll = true;
      at += 1;
      const next = words[at];
      if (next === undefined) return { why: "the words of the commit are missing after -m" };
      said.push(next);
    } else if (/^-[aqv]+$/u.test(word)) isAll ||= word.includes("a");
    else return unknown(word, "commit");
  }
  if (said.length === 0) return { why: 'give the words of the commit with it: -m "WORDS"' };
  const message = said
    .map((one) => one.trim())
    .join("\n\n")
    .trim();
  if (message === "") return { why: "the words of the commit are empty" };
  if (message.length > MOST_MESSAGE)
    return { why: `the words of the commit are longer than ${MOST_MESSAGE} letters` };
  return { adds: isAll ? ["tracked"] : [], message };
}

const MOST_SHOWN = 60;
const quoted = (text: string): string => `'${text.replaceAll("'", "'\\''")}'`;

/**
 * What the person is asked about, as a command: the words, and behind them the branch, the size, the digest and every file. The yes is
 * bound to this text, so it counts for this content alone.
 */
export function askedCommit(look: CommitLook): string {
  const { plan, branch, head, mark, tree, files, added, removed } = look;
  const names = files.slice(0, MOST_SHOWN).map(({ how, path }) => `${how} ${path}`);
  const rest = files.slice(MOST_SHOWN).map(({ path }) => path);
  const more = rest.length > 0 ? [`and ${rest.length} more (${foldersOf(rest)})`] : [];
  const after = head === null ? "the first commit" : `after ${head.slice(0, 12)}`;
  const about = `on ${branch}, ${after}, ${mark}, +${added} -${removed}, tree ${tree.slice(0, 12)}`;
  return `git commit -m ${quoted(plan.message)} # ${about}: ${[...names, ...more].join(", ")}`;
}

const MOST_FOLDERS = 20;

/** Where the files lie whose names have no room: something odd among many is at least seen by its folder. */
function foldersOf(paths: readonly string[]): string {
  const counts = new Map<string, number>();
  for (const path of paths) {
    const folder = path.includes("/") ? path.slice(0, path.indexOf("/")) : ".";
    counts.set(folder, (counts.get(folder) ?? 0) + 1);
  }
  const all = [...counts];
  const others = all.slice(MOST_FOLDERS).reduce((sum, [, count]) => sum + count, 0);
  return [
    ...all.slice(0, MOST_FOLDERS).map(([folder, count]) => `${count} in ${folder}/`),
    ...(others === 0 ? [] : [`and ${others} in other folders`]),
  ].join(", ");
}

/** So many places stand in one question to the kernel. */
const AT_ONCE = 50;

/**
 * The first file that a rule of the person keeps from the model, or null. The sandbox hides such a file from every command. A commit is made
 * outside of it, and `git show` would give the file to whoever may not read it. The question is that of a command: a run that has no other tool,
 * like the one of a command of the person, has no right to `read`.
 */
async function closedOf(
  reads: readonly string[],
  kernel: Pick<KernelAccess, "check">,
  signal: AbortSignal,
): Promise<string | null> {
  const isOpen = async (paths: readonly string[]) =>
    (await kernel.check({ permission: "fs_read", tool_class: "shell", paths: [...paths] }, signal))
      .verdict === "allow";
  for (let at = 0; at < reads.length; at += AT_ONCE) {
    const some = reads.slice(at, at + AT_ONCE);
    if (await isOpen(some)) continue;
    for (const one of some) if (!(await isOpen([one]))) return one;
  }
  return null;
}

/** The tool for commands, which gives a plain commit to these hands and everything else to the sandbox. */
export function commitsThrough(
  bash: Tool,
  hands: CommitHands,
  kernel: Pick<KernelAccess, "check">,
): Tool {
  const looks = new WeakMap<ActionRequest, CommitLook>();
  return {
    ...bash,
    async asks(values: Values, context: CallContext) {
      // Also when it was asked for in the background: it takes a moment, and nobody has to look for its end.
      const found = plainCommit(String(values.command));
      if (found === null) return bash.asks(values, context);
      const { place } = "plan" in found ? found.plan : found;
      const from = typeof values.folder === "string" ? values.folder : null;
      const folder = await hands.folderOf(place ?? ".", from, context.signal);
      if (folder === null) return bash.asks(values, context);
      if ("why" in found) throw refusedCommit(found.why);
      const look = await hands.look(found.plan, folder, context.signal);
      const closed = await closedOf(look.reads, kernel, context.signal);
      if (closed !== null)
        throw refusedCommit(
          `a rule of the user decides who reads ${oneLine(closed, 300)}, so the harness commits it for nobody. Name the other files`,
        );
      const request: ActionRequest = {
        permission: "process_exec",
        tool_class: "shell",
        command: { shell: askedCommit(look) },
      };
      looks.set(request, look);
      return [request];
    },
    async prepare(values, context, asks) {
      const [request] = asks;
      const look = request === undefined ? undefined : looks.get(request);
      if (look === undefined) return bash.prepare(values, context, asks);
      const { branch, files, plan, notStarted } = look;
      const [title = ""] = plan.message.split("\n");
      const size = `${files.length} ${files.length === 1 ? "file" : "files"}, +${look.added} -${look.removed}`;
      return {
        summary: `commit on ${branch}: ${title} (${size})`,
        effects: [{ kind: "git_commit", target: branch, after_sha256: null }],
        async run({ signal }): Promise<Outcome> {
          const id = await hands.make(look, signal);
          const left =
            notStarted.length === 0
              ? ""
              : `\n[${notStarted.join(", ")} of this project did not run: only a commit at the user's terminal starts it]`;
          const around =
            plan.left.length === 0
              ? ""
              : `\n[a commit stands alone, so this did not run: ${plan.left.join("; ")}. Ask for it in a call of its own]`;
          const text = `[committed ${id.slice(0, 12)} on ${branch}: ${size}] ${title}${left}${around}`;
          return { ok: true, effect: "done", text, value: { commit: id, branch } };
        },
      };
    },
  };
}
