/**
 * `trace export`: sends the steps of one run to the collector that the owner has set (OTLP over HTTP, plan §15, decision D72). It shows
 * first which run it is, where its steps go, how many they are, what goes with them and how much stays here. Only a yes at a terminal
 * sends, and only once.
 */
import { BRAND, KernelError, type MethodResults } from "@harness/protocol";
import { askYes } from "../ask.ts";
import type { Command, Invocation } from "../command.ts";
import { Interrupted, PersonNeeded, Refused, UsageError } from "../errors.ts";
import { EXIT, type ExitCode } from "../exit.ts";
import { languageOf } from "../history/language.ts";
import { hasPerson } from "../io.ts";
import type { KernelDoor } from "../kernel.ts";
import { findRun, shortId } from "../runs.ts";
import { facts, localTime } from "../show/look.ts";
import { isHere } from "../trace/place.ts";
import { type ExportWords, exportWords, FILE } from "../trace/words.ts";

type Parcel = MethodResults["trace.export_preview"];
type Exported = MethodResults["trace.export_run"];

export const traceExport: Command = {
  name: "trace export",
  places: ["RUN"],
  options: { "dry-run": { type: "boolean" } },
  summary: "send the steps of one run to your own collector (OTLP), after a question",
  help: `RUN is an ID, the beginning of one, or "last".
  --dry-run       write what would go to standard output, byte for byte, and send nothing
It is off until the address of a collector stands in ${FILE} of the app folder:
  {"otlp": {"url": "http://127.0.0.1:4318/v1/traces"}}
https goes to any host, and http only to this computer. For a collector that wants a key, "key" beside "url" is the name of a stored
one, and "header" the header for it (without it: authorization, with Bearer). What goes are numbers, times and hashes, and never a word of yours.
Nothing else sends traces, and there is no --yes. What goes and what stays: docs/guides/TRACES.md. Your run: ${BRAND.command} explain RUN`,
  async run(invocation) {
    const { given, io, kernel, output, look } = invocation;
    const words = exportWords(languageOf(io.env));
    // A look into a home that nobody has used does not make one.
    if (!kernel.hasHome) throw new Refused("ERR_NOT_FOUND", words.notSet);
    const run_id = await runOf(kernel, given.places[0] ?? "", words);
    const parcel = await parcelOf(kernel, run_id, words);
    // "last" can be another run than the one that the person has in mind.
    const { created_at } = await (await kernel.system()).call("run.get", { run_id });
    const run = [words.run, `${shortId(parcel)}, ${localTime(created_at)}`] as const;
    output.note(facts([run, ...shown(parcel, words)], look.width));
    if (given.options["dry-run"] === true) {
      // No line end of ours: these are the bytes.
      if (output.form === "human") output.piece(parcel.bodies.join("\n"));
      else output.result(parcel, () => "");
      return EXIT.success;
    }
    if (parcel.spans === 0) throw new Refused("ERR_NOT_FOUND", words.nothing);
    if (!hasPerson(io)) throw new PersonNeeded(words.noPerson);
    if (!(await askYes(io, words.question, words.notSent))) throw new PersonNeeded(words.notSent);
    const sent = await send(invocation, parcel, words);
    output.result(sent, () => told(sent, words));
    return exitOf(sent);
  },
};

async function runOf(kernel: KernelDoor, typed: string, words: ExportWords): Promise<string> {
  try {
    return await findRun(await kernel.system(), typed);
  } catch (error) {
    const isNone =
      error instanceof UsageError ||
      (error instanceof KernelError && error.code === "ERR_NOT_FOUND");
    if (isNone) throw new UsageError(words.noRun(typed));
    throw error;
  }
}

async function parcelOf(kernel: KernelDoor, run_id: string, words: ExportWords): Promise<Parcel> {
  const owner = await kernel.owner();
  try {
    // More than 4 MiB come through the store of the kernel, and what belongs to no project stands there under `home`.
    return await owner.call(
      "trace.export_preview",
      { run_id },
      { resolveLargeAnswer: { projectId: "home" } },
    );
  } catch (error) {
    throw said(error, words);
  }
}

/** What the kernel refuses, in the language of the person. */
function said(error: unknown, words: ExportWords): unknown {
  if (!(error instanceof KernelError)) return error;
  switch (error.code) {
    case "ERR_NOT_FOUND":
      return new Refused(error.code, words.notSet);
    case "ERR_SETTINGS_INVALID": {
      const why = words.faults[String(error.details.fault)] ?? error.message;
      return new Refused(error.code, words.badFile(why));
    }
    case "ERR_DENIED":
      return new Refused(error.code, words.staysHere);
    case "ERR_STALE_EXPORT":
      return new Refused(error.code, words.changed);
    default:
      return error;
  }
}

/** Codes after which the spans may have gone: the kernel ended meanwhile, or the first try of this same yes still works. */
const OPEN = new Set(["ERR_NEEDS_REVIEW", "ERR_INTERNAL"]);

async function send(
  { io, kernel }: Invocation,
  { run_id, sha256 }: Parcel,
  words: ExportWords,
): Promise<Exported> {
  const owner = await kernel.owner();
  try {
    return await owner.call(
      "trace.export_run",
      { run_id, agreed_sha256: sha256 },
      { signal: io.interrupted },
    );
  } catch (error) {
    // The connection ends with this command, and the kernel stops the request then.
    if (io.interrupted.aborted) throw new Interrupted(words.interrupted);
    if (
      error instanceof KernelError &&
      (OPEN.has(error.code) || error.outcome === "unknown_outcome")
    )
      throw new Refused("ERR_NEEDS_REVIEW", `${words.lost} ${words.maybe}`);
    throw said(error, words);
  }
}

function shown(parcel: Parcel, words: ExportWords): readonly (readonly [string, string])[] {
  const { attributes, bodies, host, key_header, key_name, path, spans } = parcel;
  return [
    [words.to, `${host}${path} (${isHere(host) ? words.here : words.elsewhere})`],
    ...(key_name === null || key_header === null
      ? []
      : [[words.key, words.keyIn(key_name, key_header)] as const]),
    [words.steps, words.inRequests(spans, bodies.length)],
    [words.goes, attributes.length === 0 ? words.noAttributes : attributes.join(", ")],
    [
      words.stays,
      words.left(parcel.spans_left_out, parcel.attributes_left_out, parcel.events_left_out),
    ],
  ];
}

function told(sent: Exported, words: ExportWords): string {
  const { host, http_status, outcome, rejected, taken } = sent;
  if (outcome === "taken")
    return rejected === 0 ? words.taken(taken, host) : words.someRejected(taken, rejected, host);
  const reason = sent.reason ?? "";
  const before = taken + rejected === 0 ? [] : [words.before(taken, rejected)];
  if (outcome !== "refused")
    return [words.unknown[reason]?.(host, http_status ?? 0) ?? reason, words.maybe, ...before].join(
      " ",
    );
  const why = words.refused[reason]?.(host, http_status ?? 0) ?? reason;
  const isNothing = before.length === 0 && http_status === null;
  return [why, ...(isNothing ? [words.notSent] : before)].join(" ");
}

function exitOf({ outcome, rejected }: Exported): ExitCode {
  if (outcome === "taken") return rejected === 0 ? EXIT.success : EXIT.failedCheck;
  return outcome === "refused" ? EXIT.unavailable : EXIT.reconcile;
}
