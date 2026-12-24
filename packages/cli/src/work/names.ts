/**
 * The files and folders that a goal names (plan H12, §11.6 E1): which ones are not in the project, and which names mean several files. It is
 * said and never decides: a name that is not there can be the very file that the task wants made. What is not certain is not said, because
 * a wrong word about the files costs more than none.
 */
import { access } from "node:fs/promises";
import { join } from "node:path";
import { gitIn } from "@harness/context";
import { folded } from "@harness/tools";

export interface NamesInGoal {
  /** Files and folders that are nowhere in the project. A place outside of it is not looked at. */
  readonly missing: readonly string[];
  /** Names that fit more than one file, and none of them at the place itself, with the first of their places. */
  readonly several: readonly SeveralPlaces[];
  /** Git leaves folders out here, and nobody has looked for the missing names in them. */
  readonly isPartial: boolean;
}

export interface SeveralPlaces {
  readonly name: string;
  readonly places: readonly string[];
  readonly hasMore: boolean;
}

export interface Reader {
  readonly signal?: AbortSignal;
  /** Whether the one who is told may hear of this file. Without it every file may be named. */
  readonly mayHear?: (place: string) => Promise<boolean>;
}

/** The signs of a name that stands in a sentence without anything around it. */
const SIGN = String.raw`\p{L}\p{M}\p{N}_.@\-`;
const ADDRESS = /(?<![a-z0-9+.-])[a-z][a-z0-9+.-]*:\/\/\S+/giu;
/** From the root or from home, up to the last folder in the line: a name there may have spaces too. */
const ELSEWHERE = new RegExp(String.raw`(?<![${SIGN}/])~?/[^\n]*/\S*`, "gu");
const QUOTED = /"[^"\n]*"|`[^`\n]*`|«[^»\n]*»|“[^”\n]*”|(?<![\p{L}\p{N}])'[^'\n]*'/gu;
/**
 * A path or a name. What stands right beside it must not make it a part of something else: of another path, of a pattern, of a name with
 * brackets, of a call. Two stars are bold letters.
 */
const PLACE = new RegExp(
  String.raw`(?<![${SIGN}/\\~$?!+%&#:)\]}>]|(?<!\*)\*)[${SIGN}]+(?:/[${SIGN}]+)*/?(?![${SIGN}/\\$+([{]|\*(?!\*)|\?[\p{L}\p{N}])`,
  "gu",
);
/** One folder or file that a sentence cannot show as a whole, and the rest of a path below it. */
const ODD = new RegExp(`[^${SIGN}]`, "u");
const BELOW = new RegExp(`^[${SIGN}/]*`, "u");
const ENDING =
  /[^/]\.(?:[cm]?[jt]sx?|py|rs|go|md|json|toml|ya?ml|txt|sh|sql|css|html|[ch](?:pp)?|java|kt|swift|rb|php|csv|xml)$/;
const FOLDER = /[^/]{2,}\/$/;
/** What ends like a file and is none: programs (Node.js), a site, an address of mail, and what an object of a program holds. */
const NO_FILE =
  /^(?:[A-Z][a-z]+\.js|docs\.rs|[^/]+@[^/]+|(?:self|this)\..+|(?:req|request|res|resp|response|document|window)\.(?:json|xml|html))$/;
/** A site without `https://`, two files with a stroke between them, or a short name that only the program knows. */
const NO_FOLDER = /^(?:@[^/]*|[^/]+\.[^/]+)\//;

/** What is longer, or has more names, is a list or a log, and nobody means each of them. */
const MOST_SIGNS = 20_000;
const MOST_NAMES = 100;
/** So many files with the same name are asked about. */
const MOST_ASKED = 50;
/** The first request waits for the list of the files. */
const PATIENCE_MS = 3_000;
/** So many places of a name are told. */
const MOST = 5;

const NOTHING: NamesInGoal = { missing: [], several: [], isPartial: false };

export async function namesIn(
  goal: string,
  root: string,
  { signal, mayHear = async () => true }: Reader = {},
): Promise<NamesInGoal> {
  const text = readable(goal, root);
  if (namesOf(text).length === 0) return NOTHING;
  const files = await listed(root, signal);
  if (files === null) return NOTHING;
  const names = namesOf(withoutOdd(text, files.odd));
  const looked = await Promise.all(
    names.map(async (name) => {
      if (await isThere(join(root, name))) return {};
      const fits = fitting(name);
      const places = files.known.filter(fits).map(({ path }) => path);
      if (places.length === 0) return files.leftOut.some(fits) ? {} : { missing: name };
      // With a dot before it the name says where the file is. A folder of the same name in several places is no riddle.
      if (name.startsWith("./") || name.endsWith("/")) return {};
      const first = await told(places, async (place) =>
        (await isThere(join(root, place))) ? mayHear(place) : false,
      );
      if (first.length < 2) return {};
      return { several: { name, places: first.slice(0, MOST), hasMore: first.length > MOST } };
    }),
  );
  return {
    missing: looked.flatMap(({ missing }) => missing ?? []),
    several: looked.flatMap(({ several }) => several ?? []),
    isPartial: files.isPartial,
  };
}

/** The goal without what names something outside. An accent can be a letter of its own, here and on the disk: both writings are one name. */
function readable(goal: string, root: string): string {
  const start = goal.length > MOST_SIGNS ? goal.slice(0, MOST_SIGNS).replace(/\S+$/, "") : goal;
  return (
    start
      .normalize("NFC")
      .replace(ADDRESS, " ")
      .replaceAll(`${root.normalize("NFC")}/`, "./")
      .replace(ELSEWHERE, " ")
      // The last word between quotation marks can be the end of a name with spaces, or stand for itself.
      .replace(QUOTED, (piece) => piece.replace(/(\s)\S+$/u, "$1"))
  );
}

function namesOf(text: string): readonly string[] {
  const found = (text.match(PLACE) ?? []).map((name) => name.replace(/\.+$/, ""));
  return [...new Set(found)]
    .filter((name) => ENDING.test(name) || FOLDER.test(name))
    .filter((name) => {
      const bare = name.replace(/^(?:\.\/)+/, "");
      return !(name.split("/").includes("..") || NO_FILE.test(bare) || NO_FOLDER.test(bare));
    })
    .slice(0, MOST_NAMES);
}

interface Listed {
  readonly path: string;
  /** For the comparison: no accents, small letters, and a stroke before it. */
  readonly key: string;
}

interface Files {
  readonly known: readonly Listed[];
  /** What git ignores: files, and folders as a whole. */
  readonly leftOut: readonly Listed[];
  readonly isPartial: boolean;
  /** Names of files and folders with a space or another sign that ends a word. */
  readonly odd: ReadonlySet<string>;
}

/** The files of the project, or null when git does not give their list. */
async function listed(root: string, signal: AbortSignal | undefined): Promise<Files | null> {
  const git = gitIn(root, { timeout: PATIENCE_MS, ...(signal === undefined ? {} : { signal }) });
  const list = async (...which: string[]): Promise<Listed[]> => {
    const said = await git(["ls-files", ...which, "--exclude-standard", "-z"]);
    const paths = new Set(said.normalize("NFC").split("\0"));
    paths.delete("");
    return [...paths].sort().map((path) => ({ path, key: folded(`/${path}`) }));
  };
  try {
    const [known, leftOut] = await Promise.all([list("-co"), list("-oi", "--directory")]);
    const all = [...known, ...leftOut].map(({ path }) => path).sort();
    return {
      known,
      leftOut,
      // A folder with nothing listed in it was not opened: it is ignored, or it is a repository of its own.
      isPartial: all.some(
        (path, at) =>
          path === ".gitmodules" || (path.endsWith("/") && !all[at + 1]?.startsWith(path)),
      ),
      odd: new Set(all.flatMap((path) => path.split("/")).filter((part) => ODD.test(part))),
    };
  } catch {
    // intentionally ignored: without the list nothing is certain, and then nothing is said
    return null;
  }
}

function withoutOdd(text: string, odd: ReadonlySet<string>): string {
  let left = text;
  for (const name of odd) {
    if (!left.includes(name)) continue;
    const [before = "", ...after] = left.split(name);
    left = [before, ...after.map((piece) => piece.replace(BELOW, ""))].join(" ");
  }
  return left;
}

/** Whether a file has this name, or lies in this folder, wherever that is. */
function fitting(name: string): (file: Listed) => boolean {
  const end = folded(`/${name.replace(/^(?:\.\/)+/, "")}`);
  return end.endsWith("/") ? ({ key }) => key.includes(end) : ({ key }) => key.endsWith(end);
}

const isThere = (path: string): Promise<boolean> =>
  access(path).then(
    () => true,
    () => false,
  );

/** The first places that may be told, and one more when there is one. */
async function told(
  places: readonly string[],
  may: (place: string) => Promise<boolean>,
): Promise<string[]> {
  const found: string[] = [];
  for (const place of places.slice(0, MOST_ASKED)) {
    if (found.length > MOST) break;
    if (await may(place)) found.push(place);
  }
  return found;
}

/** What nobody has looked at, beside the names that are called missing. */
export const NOT_SEARCHED = " (folders that git leaves out were not searched)";
