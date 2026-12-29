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
import { asRequest, mustBeNames, noteMissing } from "./servers.ts";

const MOST_BYTES = 1 << 20;
const run = `${BRAND.command} servers import`;

export const serversImport: Command = {
  name: "servers import",
  places: ["FILE"],
  options: {
    set: { type: "string", multiple: true },
    key: { type: "string", multiple: true },
    take: { type: "string" },
    name: { type: "string" },
    replace: { type: "boolean" },
    yes: { type: "boolean" },
  },
  summary: "add an MCP server from the server.json with which its people describe it",
  help: `FILE is a server.json, the form of the registry of MCP. With - it is read from the pipe.
  ${run} server.json --set folder=/work/notes
  ${run} server.json --key BRAVE_API_KEY=brave
  ${run} - --yes < server.json

You see the whole command, or the address, and are asked once. Then it stands in ${OWN.servers}, like one of \`servers add\`.
Nothing is fetched and nothing is started now, and a run asks before it uses the server.
  --set NAME=VALUE  what the file wants to know. Without it you read what is missing. More than once for a NAME that takes several
  --key NAME=STORED  the key that the file wants in NAME, by the name under which you have stored it (${BRAND.command} key set STORED). The
                    kernel hands it over, and it never stands in a file
  --take N          which way, when the file names several: a program here, or an address
  --name NAME       another name than the one in the file
  --replace         changes a server that has this name already
  --yes             writes it without a question

Taken are packages of npm (npx) and of PyPI (uvx) with their exact version, and addresses that speak streamable-http. A server that wants a
key inside of its address or of a word of its command is refused.`,
  run: bringIn,
};

async function bringIn(invocation: Invocation): Promise<ExitCode> {
  const { given, io, output, kernel } = invocation;
  const typed = given.places[0] ?? "";
  const values = valuesOf(textsOf(given, "set"));
  const keys = keysOf(textsOf(given, "key"));
  await mustBeNames(kernel, keys);
  const take = numberOf(given, "take") ?? null;
  const replaces = given.options.replace === true;
  const text = typed === "-" ? await ofPipe(io) : await ofFile(resolve(io.cwd, typed), typed);
  const found = readAs(text, values, take, keys);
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
  await noteMissing(invocation, [...keys.values()]);
  const { from, version, open } = found;
  const kind = found.settings.type === "http" ? "http" : "stdio";
  output.result(
    {
      ...{ name, from, version, kind, path: OWN.servers, replaced: replaces, open },
      ...(keys.size === 0 ? {} : { keys: Object.fromEntries(keys) }),
    },
    () =>
      `✓ ${name} is in ${OWN.servers}.\nNothing is started now: a run asks before it uses this server.`,
  );
  return EXIT.success;
}

function readAs(...about: Parameters<typeof fromRegistry>): Registered {
  try {
    return fromRegistry(...about);
  } catch (error) {
    throw asRequest(error, "", OWN.servers);
  }
}

/** A word as a shell would need it, so that nobody takes two words for one. */
const quoted = (word: string): string =>
  /^[\w./:=@%+,-]+$/.test(word) ? word : `'${word.replaceAll("'", "'\\''")}'`;

/** Everything that the yes is for. The words are of strangers, so each sign that moves or hides something is written out. */
function shown({ from, version, settings, open }: Registered): string[] {
  const { command, args, env, url, headers, key, keys } = settings as {
    readonly command?: string;
    readonly args?: readonly string[];
    readonly url?: string;
    readonly env?: Readonly<Record<string, string>>;
    readonly headers?: Readonly<Record<string, string>>;
    readonly key?: { readonly name: string; readonly header?: string };
    readonly keys?: Readonly<Record<string, string>>;
  };
  const stored = [
    ...Object.entries(keys ?? {}),
    ...(key === undefined ? [] : [[key.header ?? "Authorization: Bearer", key.name] as const]),
  ];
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
    ...stored.map(([place, name]) => `  with     your key ${JSON.stringify(name)} as ${place}`),
    ...open.map((one) => `  can also be told, with --set, or --key for a key: ${one}`),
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

/** `NAME=STORED`. Nothing of a wrong one is repeated: it may be the key itself. */
function keysOf(pairs: readonly string[]): Map<string, string> {
  const all = pairs.map((pair) => pair.split("="));
  const keys = new Map(all.map(([name = "", stored = ""]) => [name, stored]));
  if (all.some((parts) => parts.length !== 2 || parts.includes("")) || keys.size < all.length)
    throw new UsageError(
      "--key takes NAME=STORED once for each NAME, with the name of a stored key and never the key itself",
    );
  return keys;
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
