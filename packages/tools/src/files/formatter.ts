/**
 * A formatter after an edit (plan §7.2). The person names a command for a kind of file. The edit is written first, as every edit is. Then the
 * command reads the file on its standard input and writes the formatted text on its standard output, as a command of the run with its rules, its
 * questions and its sandbox, and our own writer puts that text into the file: a second change with digests of its own, so that the undo knows both.
 *
 * When the command fails, takes too long or gives nothing that can be used, the edit stays as it is and one line says so.
 */
import { extname } from "node:path";
import type { TaskContract, Values } from "@harness/runtime";
import { BASH, EDIT, FORMATTED, WRITE } from "../core/names.ts";
import { ToolError } from "../errors.ts";
import { oneLine } from "../text.ts";
import type { Outcome, Tool } from "../tool.ts";
import { isDigestOf } from "./edit-format.ts";
import { type Place, placeOf } from "./place.ts";
import { digestOf, readTextFile, withEndsOf } from "./text-file.ts";

/** The end of a name with its dot, in small letters, and the command for it. `{file}` stands for the path of the file in the project. */
export type Formatters = Readonly<Record<string, string>>;

const SECONDS = 10;
/** A longer file is left as it was written. */
const MOST_BYTES = 256 << 10;
/** What a shell says of a program that is not there or cannot be started. */
const ABSENT: readonly unknown[] = [126, 127];

/** An edit whose file has a formatter, as things were before it. */
export interface BeforeEdit {
  readonly place: Place;
  readonly kind: string;
  readonly command: string;
  readonly verb: string;
  readonly text: string;
}

/** A call from inside of the edit: judged, recorded and with effects of its own. */
type Call = (name: string, values: Values) => Promise<Outcome>;

export class AfterEdit {
  readonly #formatters: Formatters;
  readonly #seconds: number;
  /** Kinds whose formatter cannot work here. It was said once, and an edit after that does not try it again. */
  readonly #given = new Set<string>();

  constructor(formatters: Formatters, seconds = SECONDS) {
    this.#formatters = formatters;
    this.#seconds = seconds;
  }

  /** Null for a call after which nothing is formatted. */
  async stateBefore(
    tool: Tool,
    values: Values,
    { project }: TaskContract,
  ): Promise<BeforeEdit | null> {
    if (tool.name !== EDIT && tool.name !== WRITE) return null;
    const place = await placeOf(project.root, String(values.path));
    const kind = extname(place.relative).toLowerCase();
    const command = Object.hasOwn(this.#formatters, kind) ? this.#formatters[kind] : undefined;
    if (command === undefined || this.#given.has(kind)) return null;
    const file = await readTextFile(place);
    return { place, kind, command, verb: tool.name, text: file?.text ?? "" };
  }

  /** The answer of the edit, or the one of the formatted text when that has taken its place. */
  async after(before: BeforeEdit, edited: Outcome, call: Call): Promise<Outcome> {
    const { place, kind } = before;
    const name = `the formatter of ${kind} files`;
    const stays = (why: string): Outcome => ({
      ...edited,
      text: `${edited.text}\n[${name} ${why}]`,
    });
    const file = await readTextFile(place);
    // Somebody else has it already. The answer says what the edit has written, and the next edit hears of the rest.
    if (file === null || !isDigestOf(toldBy(edited).digest, file.sha256)) return edited;
    if (Buffer.byteLength(file.text) > MOST_BYTES)
      return stays("did not run: the file is too long for it");
    const said = await this.#asked(before, call);
    if ((await digestOf(place)) !== file.sha256)
      return stays("has changed the file by itself instead of printing the text: read it again");
    if ("why" in said) return stays(said.why);
    const text = withEndsOf(file, said.text.replace(/^\ufeff/u, ""));
    if (text === file.text) return edited;
    const { remarks = [] } = toldBy(edited);
    try {
      const about = { path: place.relative, digest: file.sha256, verb: before.verb };
      const put = await call(FORMATTED, {
        ...about,
        text,
        since: before.text,
        name,
        remarks: [...remarks],
      });
      return put.ok ? put : stays(`gave a text that was not written: ${oneLine(put.text, 300)}`);
    } catch (error) {
      if (!(error instanceof ToolError)) throw error;
      return stays(`gave a text that was not written: ${oneLine(error.message, 300)}`);
    }
  }

  async #asked(
    { place, kind, command }: BeforeEdit,
    call: Call,
  ): Promise<{ readonly text: string } | { readonly why: string }> {
    // Nobody who has said no is asked again after the next edit, and a program that is not here does not come by itself.
    const once = (why: string) => {
      this.#given.add(kind);
      return { why: `${why}. It is not tried again in this run` };
    };
    let told: Outcome;
    try {
      const line = commandOf(command, place.relative);
      told = await call(BASH, { command: line, seconds: this.#seconds });
    } catch (error) {
      if (!(error instanceof ToolError)) throw error;
      return once(`did not run: ${oneLine(error.message, 300)}`);
    }
    const { stdout = "", stderr = "", end, code, hidden } = toldBy(told);
    if (told.ok) {
      if (hidden === true) return { why: HIDES };
      return stdout === "" ? { why: "printed nothing" } : { text: stdout };
    }
    if (told.code === "ERR_TOOL_TIMEOUT") return { why: `did not end in ${this.#seconds} s` };
    if (end !== "exited") return { why: `did not end by itself: ${oneLine(told.text, 300)}` };
    const first = oneLine(stderr.trim().split("\n")[0] ?? "", 300);
    return ABSENT.includes(code)
      ? once(`cannot be started here: ${first}`)
      : { why: `ended with ${code}: ${first}` };
  }
}

const HIDES = "was not used: the file has a stored secret, which no command prints";

/** The command with the file on its standard input. A name that begins like an option is none here. */
export function commandOf(command: string, relative: string): string {
  const name = quoted(relative.startsWith("-") ? `./${relative}` : relative);
  return `${command.replaceAll("{file}", () => name)} < ${name}`;
}

const quoted = (text: string): string => `'${text.replaceAll("'", "'\\''")}'`;

/** What `bash` and an edit say to a script. */
interface Told {
  readonly digest?: string;
  readonly remarks?: readonly string[];
  readonly stdout?: string;
  readonly stderr?: string;
  readonly end?: string;
  readonly code?: number | null;
  readonly hidden?: boolean;
}
const toldBy = ({ value }: Outcome): Told => (value ?? {}) as Told;
