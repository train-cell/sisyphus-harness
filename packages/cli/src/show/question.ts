/** A question of the kernel to a person: exactly what would happen after a yes (plan H12). */
import { type ApprovalQuestion, askedFiles } from "@harness/protocol";
import type { FileAsked } from "@harness/tools";
import type { Language } from "../history/language.ts";
import { filesText } from "./asked-files.ts";
import { duration, facts, type Look, localTime, wrapped } from "./look.ts";
import { networkRow } from "./network.ts";
import { linesOfJob, proposedJob } from "./proposed-job.ts";
import { everySign, everySignInALine } from "./signs.ts";
import { exact } from "./spoken.ts";

type Values = { readonly [name: string]: unknown };

/**
 * `files`: those that it would change. `most`: so many of their lines, and how many more there are. `others`: the questions that the same answer is for
 * (D291). They differ in nothing but what they do, so that stands here for each of them, whole.
 */
export function questionText(
  question: ApprovalQuestion,
  look: Look,
  files: readonly FileAsked[] | null = null,
  most = Infinity,
  others: readonly ApprovalQuestion[] = [],
): string {
  const { approval, short_code } = question;
  const isJob = proposedJob(question) !== null;
  const language = look.language ?? "en";
  const lines = [...(isJob ? linesOfJob(approval, language) : linesOfAct(approval, language))];
  for (const other of others) lines.push(["and", `${doneBy(other)}  (${other.short_code})`]);
  lines.push(["until", localTime(approval.expires_at_utc)]);
  if (approval.base_revision !== null) lines.push(["commit", approval.base_revision.slice(0, 12)]);
  const body = lines.map(([name, text]) => {
    const [first = "", ...rest] = wrapped(everySign(text), look.width - 11).split("\n");
    return [
      `${look.quiet(name.padEnd(9))}${first}`,
      ...rest.map((line) => `         ${line}`),
    ].join("\n");
  });
  const isChange = askedFiles(approval) !== null;
  const kind = isJob ? "new job" : isChange ? "file change" : approval.kind.replaceAll("_", " ");
  const whole = [look.strong(`${short_code}  ${kind}`), ...body].join("\n");
  const facts = look.speaks === true ? exact(whole) : whole;
  const rows = files === null ? facts : `${facts}\n${filesText(files, look, most)}`;
  return others.length === 0
    ? rows
    : `${rows}\n${look.strong(togetherText(1 + others.length, look.language))}`;
}

/** What this one alone does: its whole command, or what it does to which files. */
export function doneBy({ approval }: Pick<ApprovalQuestion, "approval">): string {
  const { command } = ((approval.payload as Values).request ?? {}) as {
    readonly command?: { argv?: string[]; shell?: string };
  };
  return command === undefined ? approval.summary : commandText(command);
}

/** What one answer to several questions means, in the words of the person. */
export const togetherText = (count: number, language: Language = "en"): string =>
  language === "el"
    ? `${count} όμοια: το ναι είναι για ακριβώς αυτά, από μία φορά το καθένα, και το όχι για όλα`
    : `${count} that are alike: a yes is for exactly these, once each, and a no is for all of them`;

type Line = readonly [name: string, text: string];

/** What the person decides about, for a terminal. The words can come from a file of a project: each sign that a terminal would obey is written out. */
export const rowsText = (rows: readonly Line[], look: Look): string =>
  facts(
    rows.map(([name, text]) => [
      everySignInALine(name),
      text.split("\n").map(everySign).join("\n"),
    ]),
    look.width,
    look.quiet,
  );

/** What one act of a run would do. */
function linesOfAct(approval: ApprovalQuestion["approval"], language: Language): Line[] {
  const payload = approval.payload as Values;
  const request = (payload.request ?? {}) as Values;
  const server = payload.server as Values | undefined;
  const command = request.command as { argv?: string[]; shell?: string } | undefined;
  return [
    ["what", approval.summary],
    // The whole command, not only the beginning that the summary has.
    ...(command === undefined ? [] : [["command", commandText(command)] as const]),
    ...(server === undefined
      ? [["where", folderOf(approval.target, request)] as const]
      : [["where", "a folder of its own, and not the project"] as const, ...variablesOf(server)]),
    ["may use", approval.scopes.map(textOfScope).join(", ")],
    ...networkRow(payload, language),
    ...openedOf(payload.sandbox as Values | undefined),
    ...(typeof payload.wall_ms === "number"
      ? [["at most", duration(payload.wall_ms)] as const]
      : []),
    [
      "asked by",
      `${approval.issuer.kind}${approval.run_id === undefined ? "" : `, run ${approval.run_id}`}`,
    ],
  ];
}

/** What a program of a server gets beside its keys, which stand in the summary. */
function variablesOf({ env }: Values): Line[] {
  const all = Object.entries((env ?? {}) as Values);
  if (all.length === 0) return [];
  return [["with", all.map(([name, value]) => `${name}=${JSON.stringify(value)}`).join(" ")]];
}

export function commandText({ argv, shell }: { argv?: string[]; shell?: string }): string {
  if (shell !== undefined) return shell;
  // With quotes, so that a space inside of a word is not read as the end of it.
  return (argv ?? [])
    .map((word) => (/^[\p{L}\p{N}_./:=@%+,-]+$/u.test(word) ? word : JSON.stringify(word)))
    .join(" ");
}

/** Where it happens. The target is only the project, and a command can ask for another folder, whose name counts from there. */
function folderOf(target: string, { folder }: Values): string {
  if (typeof folder !== "string" || folder === ".") return target;
  return folder.startsWith("/") ? folder : `${target}/${folder}`;
}

/** What the person has opened for commands. The yes is for a command with exactly this. */
export function openedOf(sandbox: Values | undefined): (readonly [string, string])[] {
  const { tools, path } = sandbox ?? {};
  const folders = [tools, path].flatMap((list) => (Array.isArray(list) ? list.map(String) : []));
  return folders.length === 0 ? [] : [["with", [...new Set(folders)].join(", ")]];
}

const textOfScope = (scope: unknown): string =>
  typeof scope === "string" ? scope : JSON.stringify(scope);
