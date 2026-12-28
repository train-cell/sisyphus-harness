/**
 * `overlay export`: a folder with changes of a person for the public project (plan §10.8 "Where the PR goes", §16.2). It sends nothing and
 * changes nothing here. The engine writes the folder only when nothing private is in it, and here a person reads what it has found.
 */
import { textOf } from "../arguments.ts";
import { Person } from "../ask.ts";
import type { Command, Invocation } from "../command.ts";
import { Interrupted, PersonNeeded, UsageError } from "../errors.ts";
import { EXIT } from "../exit.ts";
import { languageOf } from "../history/language.ts";
import { hasPerson } from "../io.ts";
import { facts, type Look, wrapped } from "../show/look.ts";
import { type Found, type Leaving, OverlayRefused } from "./engine.ts";
import { type ExportWords, exportWords } from "./export-words.ts";
import { asked, notesText, wordsFor } from "./say.ts";
import type { OverlayWords } from "./words.ts";

/** So many places fill a screen. `--json` has all of them. */
const SHOWN = 40;
const [UNREADABLE, OWNER] = ["unreadable", "owner-data"];
/** Before the kind itself stands where it is, and that is no part of what the person lets out. */
const WHERE = /^(?:in the [a-z0-9 ]+|from before your changes): /;

export const overlayExport: Command = {
  name: "overlay export",
  places: ["CHANGE..."],
  options: {
    all: { type: "boolean" },
    to: { type: "string" },
    name: { type: "string" },
    mail: { type: "string" },
  },
  summary: "a folder with your changes for the public project, when nothing private is in them",
  help: `CHANGE is the ID of a change, or the beginning of a commit of yours. It sends nothing: it writes a new folder and says how you can send it.
  --all          everything of yours, in the place of single changes
  --to FOLDER    a folder that is not there yet, outside of the harness
  --name NAME    who has made the changes, for everybody to read. Without it you are asked at a terminal
  --mail ADDRESS the same for the mail address. The ones that git has here are never taken by themselves
Before the folder is written, everything that would leave is searched for your names, addresses, keys, projects and notes, in Greek and Latin
letters. When something is found, or when a file cannot be read, there is no folder, and you read where it stands. Nobody can find everything:
read the folder yourself before you send it.`,
  async run(invocation) {
    const { given, io, look, output } = invocation;
    const words = wordsFor(invocation);
    const own = exportWords(languageOf(io.env));
    const to = textOf(given, "to");
    if (to === undefined || to === "") throw new UsageError(own.needsTo);
    if ((given.options.all === true) === given.places.length > 0)
      throw new UsageError(own.needsWhat);
    const { name, mail } = await signOf(invocation, own);
    const wish = [`--to=${to}`, `--below=${io.cwd}`, `--name=${name}`, `--mail=${mail}`];
    const places = given.places.length > 0 ? ["--", ...given.places] : [];
    const done = await explained(invocation, own, words, () =>
      asked<Leaving>(
        invocation,
        { ...words, steps: { ...words.steps, ...own.steps } },
        "export",
        ...wish,
        ...places,
      ),
    );
    output.result(done, () => folderText(done, own, words, look));
    return EXIT.success;
  },
};

/** The name of git is private until the person says something else, so it is not even offered. */
async function signOf(
  { given, io, look, output }: Invocation,
  own: ExportWords,
): Promise<{ name: string; mail: string }> {
  const [name, mail] = [textOf(given, "name"), textOf(given, "mail")];
  if (name !== undefined && mail !== undefined) return { name, mail };
  if (!hasPerson(io)) {
    const missing = [["--name", name] as const, ["--mail", mail] as const]
      .filter(([, said]) => said === undefined)
      .map(([option]) => option);
    throw new PersonNeeded(own.nobodyToAsk(missing.join(" ")));
  }
  output.note([own.nobodyFinds, own.sign].map((one) => wrapped(one, look.width)).join("\n\n"));
  const person = new Person(io);
  const answer = async (question: string) => {
    const typed = await person.line(question);
    if (typed === null || io.interrupted.aborted) throw new Interrupted(own.stopped);
    return typed.trim();
  };
  try {
    // An empty name is refused by the engine. Nobody has to answer another question for that.
    const who = name ?? (await answer(own.askName));
    return { name: who, mail: mail ?? (who === "" ? "" : await answer(own.askMail)) };
  } finally {
    person.close();
  }
}

function folderText(done: Leaving, own: ExportWords, words: OverlayWords, look: Look): string {
  const { width } = look;
  const lines = [
    look.good(wrapped(own.isThere(done.folder), width)),
    wrapped(own.notSent, width),
    "",
    facts(
      [
        [own.changes, done.commits.map(({ title }) => title).join("\n")],
        [own.release, done.release],
        [own.signed, done.sign],
      ],
      width,
    ),
    "",
  ];
  const said = [
    ...(done.is_one && done.commits[0] !== undefined ? [own.isOne] : []),
    ...(done.already_there.length > 0 ? [own.alreadyThere(done.already_there.join(", "))] : []),
    ...(done.known > 0 ? [own.known(done.known)] : []),
  ];
  lines.push(...notesText(done.notes, words, look), ...said.map((one) => wrapped(one, width)));
  if (done.pictures.length > 0)
    lines.push(look.warn(wrapped(own.pictures(done.pictures.join(", ")), width)));
  if (done.allowed.length > 0)
    lines.push(look.warn(own.letOut), foundText(done.allowed, own, width));
  // Before the commands, because with them it leaves. They are not wrapped: a person copies them.
  return [
    ...lines,
    look.warn(wrapped(own.nobodyFinds, width)),
    wrapped(own.howToSend, width),
    ...done.commands.map((one) => `  ${one}`),
  ].join("\n");
}

/** Before the refusal itself the person reads each place, and how it can go on. */
export async function explained<T>(
  { output, look }: Invocation,
  own: ExportWords,
  words: OverlayWords,
  act: () => Promise<T>,
): Promise<T> {
  try {
    return await act();
  } catch (error) {
    if (!(error instanceof OverlayRefused)) throw error;
    const { found = [], allowed = [], list, anew, notes = [] } = error.more;
    const [first] = found;
    if (first === undefined) throw error;
    if (notes.length > 0) output.note(notesText(notes, words, look).join("\n"));
    output.note([look.bad(own.found), foundText(found, own, look.width)].join("\n"));
    if (allowed.length > 0)
      output.note([look.warn(own.letOut), foundText(allowed, own, look.width)].join("\n"));
    output.note(wrapped(own.goOn, look.width));
    // The commands are not wrapped: a person copies them.
    if (anew)
      output.note(
        [
          wrapped(own.anew(anew.commits.join(", ")), look.width),
          ...anew.commands.map((one) => `  ${one}`),
        ].join("\n"),
      );
    if (found.some(({ rule }) => rule === UNREADABLE))
      output.note(wrapped(own.unreadable, look.width));
    if (list !== undefined) output.note(allowText(first, list, own, look.width));
    throw error;
  }
}

function foundText(found: readonly Found[], own: ExportWords, width: number): string {
  const rows = found.slice(0, SHOWN).map((one): [string, string] => {
    const how = one.how.map((way) => own.ways[way] ?? way).join(", ");
    const what = how === "" ? own.kind(one.kind) : `${own.kind(one.kind)} (${how})`;
    const why = one.allowed === null ? "" : `. ${one.allowed}`;
    return [`  ${one.path}${one.line > 0 ? `:${one.line}` : ""}`, `${what}${why} [${one.rule}]`];
  });
  const rest = found.length - SHOWN;
  return [facts(rows, width), ...(rest > 0 ? [`  ${own.more(rest)}`] : [])].join("\n");
}

/** What stands in the own list of the person when one of these may leave. */
const allowText = (one: Found, list: string, own: ExportWords, width: number): string =>
  [
    wrapped(own.orLet(list), width),
    "  version = 1",
    "  [[allow]]",
    `  rule = "${one.rule}"`,
    // One kind of them alone: with the name of an account the full name would leave too.
    ...(one.rule === OWNER ? [`  kind = "${one.kind.replace(WHERE, "")}"`] : []),
    `  path = ${JSON.stringify(one.fits)}`,
    `  reason = "${own.reason}"`,
  ].join("\n");
