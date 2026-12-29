/** What the engine says about the overlay. Git and the files are the work of `python/harness_evolve/overlay`; nothing is decided here. */
import type { Invocation } from "../command.ts";
import { Interrupted, NotAvailable, Refused } from "../errors.ts";
import { askPython, ROOT } from "../trials/python.ts";

export interface Note {
  readonly code: string;
  readonly about: readonly string[];
  /** The same in English. */
  readonly text: string;
}

export interface OwnCommit {
  readonly commit: string;
  readonly title: string;
  /** The ID of a change of the harness. Null: the person's own work. */
  readonly change: string | null;
  readonly seconds: number;
  /** A later commit has taken it back. */
  readonly is_out: boolean;
  readonly takes_back: string | null;
}

export interface Standing {
  readonly is_on_it: boolean;
  /** Null when the checkout stands on no branch. */
  readonly branch: string | null;
  readonly commit: string;
  /** The commit of the release under it. Null: there is no overlay. */
  readonly base: string | null;
  readonly release: string | null;
  readonly own: readonly OwnCommit[];
  readonly changed: readonly string[];
  /** Files that git has been told not to write here. */
  readonly left_out: readonly string[];
  readonly beside: readonly string[];
  readonly conflicts: readonly string[];
  readonly begun: string | null;
  /** Accepted changes that are not in it. */
  readonly waits: readonly {
    readonly change: string;
    readonly status: string;
    readonly title: string;
  }[];
  /** What a stopped command has become. */
  readonly ended: {
    readonly kind: string;
    readonly how: "finished" | "taken_back";
    readonly kept: readonly string[];
  } | null;
  /** Another command works at it now. */
  readonly busy: string | null;
  readonly notes: readonly Note[];
}

/** What an act would do, with the commit on which the checkout stood when this was found out. */
interface Shown {
  readonly onto: string;
  /** Only after it was done: the commit on which the checkout stands now. */
  readonly commit?: string;
  readonly notes: readonly Note[];
}

export interface Beginning extends Shown {
  readonly base: string;
  readonly release: string;
  readonly own: readonly OwnCommit[];
  readonly edits: readonly string[];
  readonly beside: readonly string[];
  readonly protected: readonly string[];
}

export interface Taking extends Shown {
  readonly change: string;
  readonly title: string;
  readonly why: string;
  readonly paths: readonly string[];
  readonly status?: string;
}

export interface Dropping extends Shown {
  readonly change: string;
  readonly title: string;
  readonly paths: readonly string[];
}

interface Theirs {
  readonly path: string;
  /** The commits of the person that have changed it. */
  readonly own: readonly OwnCommit[];
}

export interface Updating extends Shown {
  /** The commit of the release. */
  readonly to: string;
  readonly release: string;
  readonly from: string;
  readonly commits: number;
  readonly own: readonly OwnCommit[];
  readonly paths: readonly string[];
  readonly protected: readonly Theirs[];
}

export interface GoingBack extends Shown {
  readonly to: string;
  readonly release: string;
  readonly from: string | null;
  /** What the person has done since the update. */
  readonly lost: readonly OwnCommit[];
  /** The name of git that leads to it. Before the yes it ends with `…`. Null: there is nothing to keep. */
  readonly left: string | null;
  readonly paths: readonly string[];
}

/** Something that may not leave, or that the person lets out. The word itself is never in it. */
export interface Found {
  /** Also the way into an archive: `a.zip › b.txt`. A name that has the word in it is hidden. */
  readonly path: string;
  /** 0: it is no text with lines. */
  readonly line: number;
  readonly rule: string;
  /** In English. */
  readonly kind: string;
  /** The ways of writing that led to it. */
  readonly how: readonly string[];
  /** The reason of the person. */
  readonly allowed: string | null;
  /** The path for the own list of the person, with `*` for what is hidden. */
  readonly fits: string;
  /** The own commit with which it leaves. Empty: it is not in one alone. */
  readonly commit: string;
}

/** A folder for the public project. */
export interface Leaving {
  readonly folder: string;
  readonly files: readonly string[];
  readonly base: string;
  readonly release: string;
  readonly commits: readonly { readonly title: string; readonly paths: readonly string[] }[];
  readonly is_one: boolean;
  readonly already_there: readonly string[];
  readonly sign: string;
  /** Also recordings. */
  readonly pictures: readonly string[];
  readonly allowed: readonly Found[];
  /** How many names of the person stand in the public release too. */
  readonly known: number;
  readonly commands: readonly string[];
  readonly notes: readonly Note[];
}

/** What a person needs to go on after a refusal. */
export interface More {
  readonly found?: readonly Found[];
  readonly allowed?: readonly Found[];
  /** The own list of the person, in which an exception stands. */
  readonly list?: string;
  /** The commits out of which something has to go, the oldest first, and how git makes them anew. */
  readonly anew?: {
    readonly commits: readonly string[];
    readonly commands: readonly string[];
  } | null;
  readonly notes?: readonly Note[];
  /** The file in which both sides of each conflict stand. */
  readonly report?: string;
  readonly to?: string;
  readonly conflicts?: readonly Theirs[];
  readonly protected?: readonly Theirs[];
}

/** A refusal of the engine with the names that it is about, so that it can be said in the language of the person. */
export class OverlayRefused extends Refused {
  readonly about: readonly string[];
  override readonly more: More;

  constructor(code: string, message: string, about: readonly string[], more: More) {
    super(code, message);
    this.about = about;
    this.more = more;
  }
}

/** What the engine says on its way: `overlay: check`. */
const STEP = /^overlay: ([a-z ]+)$/;

/** The checkout is the one that this program itself runs out of. */
export async function overlaySays<T>(
  { io, kernel }: Invocation,
  tells: (step: string) => void,
  command: string,
  ...words: readonly string[]
): Promise<T> {
  try {
    await kernel.system();
  } catch (error) {
    // A new version that does not start is the best reason to go back.
    if (command !== "back") throw error;
  }
  const where = ["--app-home", kernel.appHome, "--checkout", ROOT];
  // First what we say ourselves: after `--` every word is one of the person.
  const args = ["-m", "harness_evolve", "overlay", command, ...where, ...words];
  const onLine = (line: string) => {
    const [, step] = STEP.exec(line) ?? [];
    if (step !== undefined) tells(step);
  };
  const { code, out, err } = await askPython({ args, io, onLine });
  if (code === 0) return JSON.parse(out) as T;
  if (io.interrupted.aborted || code === 130) throw new Interrupted("stopped");
  const refused = refusalOf(out);
  if (refused !== null) throw refused;
  throw new NotAvailable(`it broke off: ${err.trim().split("\n").at(-1) ?? code}`);
}

function refusalOf(out: string): OverlayRefused | null {
  if (!out.trimStart().startsWith("{")) return null;
  const { code, message, about, more } = JSON.parse(out) as {
    readonly code: string;
    readonly message: string;
    readonly about: readonly string[];
    readonly more: More;
  };
  return new OverlayRefused(code, message, about, more);
}
