/**
 * `servers import`: a server of tools as its people describe it in the registry of MCP (`server.json`). The file is a text of strangers and says
 * which program starts, so the person sees the whole command and is asked. Nothing is fetched and nothing is started here.
 */
import { open } from "node:fs/promises";
import { resolve } from "node:path";
import { fromRegistry, OWN, type Registered, readOwn, setOwnServer } from "@harness/importers";
import { BRAND } from "@harness/protocol";
import { numberOf, textOf, textsOf } from "../arguments.ts";
import { askYes } from "../ask.ts";
import { codeOf } from "../cause.ts";
import type { Command, Invocation } from "../command.ts";
import { PersonNeeded, UsageError } from "../errors.ts";
import { EXIT, type ExitCode } from "../exit.ts";
import { hasPerson, type Io, readAll } from "../io.ts";
import { everySign } from "../show/signs.ts";
import { asRequest } from "./servers.ts";

const MOST_BYTES = 1 << 20;
const run = `${BRAND.command} servers import`;

export const serversImport: Command = {
  name: "servers import",
  places: ["FILE"],
  options: {
    set: { type: "string", multiple: true },
    take: { type: "string" },
    name: { type: "string" },
    replace: { type: "boolean" },
    yes: { type: "boolean" },
  },
  summary: "add an MCP server from the server.json with which its people describe it",
  help: `FILE is a server.json, the form of the registry of MCP. With - it is read from the pipe.
  ${run} server.json --set folder=/work/notes
  ${run} - --yes < server.json

You see the whole command, or the address, and are asked once. Then it stands in ${OWN.servers}, like one of \`servers add\`.
Nothing is fetched and nothing is started now, and a run asks before it uses the server.
  --set NAME=VALUE  what the file wants to know. Without it you read what is missing. More than once for a NAME that takes several
  --take N          which way, when the file names several: a program here, or an address
  --name NAME       another name than the one in the file
  --replace         changes a server that has this name already
  --yes             writes it without a question

Taken are packages of npm (npx) and of PyPI (uvx) with their exact version, and addresses that speak streamable-http. A server that needs a key
is refused, because this file is plain text.`,
  run: bringIn,
};

async function bringIn({ given, io, output, kernel }: Invocation): Promise<ExitCode> {
  const typed = given.places[0] ?? "";
  const values = valuesOf(textsOf(given, "set"));
  const take = numberOf(given, "take") ?? null;
  const replaces = given.options.replace === true;
  const text = typed === "-" ? await ofPipe(io) : await ofFile(resolve(io.cwd, typed), typed);
  const found = readAs(text, values, take);
  const name = textOf(given, "name") ?? found.name;
  const own = await readOwn(kernel.appHome);
  if (!replaces && own.servers.some(({ settings }) => settings.name === name))
    throw new UsageError(
      `${OWN.servers} has a server ${name} already. Add --replace to change it, or --name for another name`,
    );
  output.note(shown(found).join("\n"));
  if (given.options.yes !== true) {
    // The pipe holds the file, so an answer could not come through it.
    if (typed === "-" || !hasPerson(io))
      throw new PersonNeeded("nobody can be asked here. Read the lines above and add --yes");
    const question = `Add ${everySign(name)} to ${OWN.servers}?`;
    if (!(await askYes(io, question, "nothing was written"))) {
      output.result({ name, written: false }, () => "Nothing was written.");
      return EXIT.denied;
    }
  }
  try {
    await setOwnServer(kernel.appHome, name, found.settings, { replaces });
  } catch (error) {
    throw asRequest(error, name, OWN.servers);
  }
  const { from, version, open } = found;
  const kind = found.settings.type === "http" ? "http" : "stdio";
  output.result(
    { name, from, version, kind, path: OWN.servers, replaced: replaces, open },
    () =>
      `✓ ${name} is in ${OWN.servers}.\nNothing is started now: a run asks before it uses this server.`,
  );
  return EXIT.success;
}

function readAs(text: string, values: Map<string, string[]>, take: number | null): Registered {
  try {
    return fromRegistry(text, values, take);
  } catch (error) {
    throw asRequest(error, "", OWN.servers);
  }
}

/** A word as a shell would need it, so that nobody takes two words for one. */
const quoted = (word: string): string =>
  /^[\w./:=@%+,-]+$/.test(word) ? word : `'${word.replaceAll("'", "'\\''")}'`;

/** Everything that the yes is for. The words are of strangers, so each sign that moves or hides something is written out. */
function shown({ from, version, settings, open }: Registered): string[] {
  const { command, args, env, url, headers } = settings as {
    readonly command?: string;
    readonly args?: readonly string[];
    readonly url?: string;
    readonly env?: Readonly<Record<string, string>>;
    readonly headers?: Readonly<Record<string, string>>;
  };
  const pairs = Object.entries(env ?? headers ?? {}).map(([key, value]) =>
    env === undefined ? `${key}: ${value}` : `${key}=${quoted(value)}`,
  );
  const goes =
    command === undefined
      ? `  goes to  ${url}`
      : `  starts   ${[command, ...(args ?? [])].map(quoted).join(" ")}`;
  return [
    `${from} ${version}`,
    goes,
    ...pairs.map((pair) => `  with     ${pair}`),
    ...open.map((one) => `  can also be told, with --set: ${one}`),
  ].map(everySign);
}

/** `NAME=VALUE`, split at the first `=`. A name can come several times. */
function valuesOf(pairs: readonly string[]): Map<string, string[]> {
  const values = new Map<string, string[]>();
  for (const pair of pairs) {
    const at = pair.indexOf("=");
    // The pair is not repeated: it may be a key that was typed in the wrong place.
    if (at <= 0) throw new UsageError("--set takes NAME=VALUE, with the name before the first =");
    const name = pair.slice(0, at).replace(/^-+/, "");
    values.set(name, [...(values.get(name) ?? []), pair.slice(at + 1)]);
  }
  return values;
}

const tooLong = (typed: string): never => {
  throw new UsageError(`${typed} is longer than ${MOST_BYTES >> 20} MiB`);
};

async function ofPipe(io: Io): Promise<string> {
  return ((await readAll(io, MOST_BYTES)) ?? tooLong("the text from the pipe")).toString("utf8");
}

async function ofFile(place: string, typed: string): Promise<string> {
  try {
    const file = await open(place, "r");
    try {
      const seen = await file.stat();
      if (!seen.isFile()) throw new UsageError(`${typed} is no file`);
      if (seen.size > MOST_BYTES) tooLong(typed);
      return await file.readFile("utf8");
    } finally {
      await file.close();
    }
  } catch (error) {
    if (codeOf(error) === "ENOENT") throw new UsageError(`${typed} is not there`);
    throw error;
  }
}
