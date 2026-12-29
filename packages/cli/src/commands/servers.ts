/**
 * `servers add` and `servers remove`: an MCP server that the person names goes into `config/mcp.json` of the app folder, the file that a
 * run reads by hand as well (plan M1.9). The check is the one that a run makes of a server that it reads: a credential is refused, and the
 * file stays private. Nothing is started here, and a run asks before it uses the server.
 */
import { BRAND } from "@harness/protocol";
import { textOf, textsOf } from "../arguments.ts";
import type { Command, Invocation } from "../command.ts";
import { KEY_IS_KNOWN, UsageError } from "../errors.ts";
import { EXIT, type ExitCode } from "../exit.ts";
import { ASKED_FOR } from "./key.ts";

const run = BRAND.command;

export const serversAdd: Command = {
  name: "servers add",
  places: ["NAME", "COMMAND..."],
  options: {
    address: { type: "string" },
    env: { type: "string", multiple: true },
    key: { type: "string", multiple: true },
    header: { type: "string" },
    replace: { type: "boolean" },
  },
  summary: "add an MCP server of your own: a program after --, or an address with --address",
  help: `NAME is the name that the tools of the server get: letters, digits, dashes and underscores, like docs-2.
  ${run} servers add docs -- npx -y docs-server --port 3
  ${run} servers add web --address https://docs.example/mcp
  ${run} servers add web --address https://docs.example/mcp --key docs-key --header X-API-Key
  ${run} servers add search --key BRAVE_API_KEY=brave -- npx --prefix=/ -y brave-server@1.2.3

  --address URL   an address that starts with https (or with http on this computer only). Not with a COMMAND
  --env NAME=VALUE  a variable for the program, can be given more than once. A name that looks like a key is refused
  --key NAME      the server at this address gets the key that you have stored under NAME (${run} key set NAME). The kernel adds it
  --key VARIABLE=NAME  the program gets that key in this variable, more than once for several. It can give the key to anybody. The kernel
                  starts it, and not in the project
  --header NAME   the header for the key of an address, such as X-API-Key. Without it: Authorization: Bearer
  --replace       changes a server that has this name already. Without it a name that is there is refused

Nothing is started and nothing is asked now. A run asks before it uses the server. A key never goes into this file, only the name of a
stored one.`,
  run: add,
};

export const serversRemove: Command = {
  name: "servers remove",
  places: ["NAME"],
  options: {},
  aboutKeys: ASKED_FOR,
  summary: "take one of your own MCP servers out of your file",
  help: `NAME is the name of the server. The others stay as they are.`,
  run: remove,
};

async function add(invocation: Invocation): Promise<ExitCode> {
  const { given, output, kernel } = invocation;
  const [name = "", ...command] = given.places;
  const address = textOf(given, "address");
  const env = (given.options.env ?? []) as readonly string[];
  const replaces = given.options.replace === true;
  if (address !== undefined && command.length > 0)
    throw new UsageError(
      `give a COMMAND after -- or an --address, not both. See: ${run} servers add --help`,
    );
  if (address === undefined && command.length === 0)
    throw new UsageError(
      `${name} needs a COMMAND after -- (a program), or --address URL (an address). See: ${run} servers add --help`,
    );
  if (address === undefined && /^[a-z][a-z0-9+.-]*:\/\//i.test(command[0] ?? ""))
    throw new UsageError("an address is given with --address URL, not as a word of the command");
  if (address !== undefined && env.length > 0)
    throw new UsageError("--env is for a program, not for an address");
  const keys = textsOf(given, "key");
  const header = textOf(given, "header");
  if (address === undefined && header !== undefined)
    throw new UsageError(
      "--header is for an --address. A program gets a key with --key VARIABLE=NAME",
    );
  if (address !== undefined && keys.length > 1) throw new UsageError("an address gets one --key");
  const ofProgram = address === undefined ? keysOf(keys) : {};
  const key = address === undefined ? undefined : keys[0];
  if (address !== undefined && key === undefined && header !== undefined)
    throw new UsageError("--header is for a key, so it goes with --key NAME");
  const names = key === undefined ? Object.values(ofProgram) : [key];
  await mustBeNames(kernel, key === undefined ? Object.entries(ofProgram) : [["", key]]);
  const settings: Record<string, unknown> =
    address === undefined
      ? {
          command: command[0],
          ...(command.length > 1 ? { args: command.slice(1) } : {}),
          ...(env.length > 0 ? { env: envOf(env) } : {}),
          ...(keys.length > 0 ? { keys: ofProgram } : {}),
        }
      : {
          ...{ type: "http", url: address },
          ...(key === undefined
            ? {}
            : { key: { name: key, ...(header === undefined ? {} : { header }) } }),
        };
  const { setOwnServer, OWN } = await import("@harness/importers");
  try {
    await setOwnServer(kernel.appHome, name, settings, { replaces });
  } catch (error) {
    throw asRequest(error, name, OWN.servers);
  }
  await noteMissing(invocation, names);
  output.result(
    {
      ...{ name, kind: address === undefined ? "stdio" : "http", path: OWN.servers },
      ...(key === undefined ? {} : { key }),
      ...(keys.length > 0 && address === undefined ? { keys: ofProgram } : {}),
      replaced: replaces,
    },
    () =>
      [
        `✓ ${name} is in ${OWN.servers}.`,
        "Nothing is started now: a run asks before it uses this server.",
      ].join("\n"),
  );
  return EXIT.success;
}

/** So may a key look that was typed in the place of its name: twelve signs and a digit among them, or sixteen without a break. */
const MAY_BE_A_KEY = /^(?=.*\d).{12,}$|[a-z0-9]{16}/i;

/**
 * Before anything is written or shown: a word that may be the key itself counts as a name only when a key is stored under it. A plain name can come
 * before its key.
 */
export async function mustBeNames(
  kernel: Invocation["kernel"],
  /** What each name is for, or nothing for an address. */
  names: Iterable<readonly [variable: string, name: string]>,
): Promise<void> {
  for (const [variable, name] of names) {
    if (!MAY_BE_A_KEY.test(name) || (await isStored(kernel, name))) continue;
    // The two can have been changed over, so the variable is looked at before it is repeated.
    const place = variable === "" || MAY_BE_A_KEY.test(variable) ? "--key" : `--key ${variable}=`;
    throw new UsageError(
      `no key is stored under the name after ${place}, and it looks like a key itself, so it is neither kept nor repeated here. --key takes the NAME of a stored key: ${run} key set NAME. ${KEY_IS_KNOWN}`,
    );
  }
}

/** Says which of these keys are not there yet. The file has taken them, so each has the form of a name and can be repeated. */
export async function noteMissing(
  { kernel, output }: Pick<Invocation, "kernel" | "output">,
  names: readonly string[],
): Promise<void> {
  for (const name of new Set(names)) {
    if (!(await isStored(kernel, name)))
      output.note(`! no key ${name} is stored yet. Store it: ${run} key set ${name}`);
  }
}

/** Without a home there is no kernel to ask, and nothing is stored. */
async function isStored(kernel: Invocation["kernel"], name: string): Promise<boolean> {
  // The kernel takes no other form, and it is not asked about one.
  if (!kernel.hasHome || !/^[a-z0-9][a-z0-9._-]{0,63}$/.test(name)) return false;
  return (await (await kernel.system()).call("trust.secret_status", { name })).is_set;
}

async function remove({ given, output, kernel }: Invocation): Promise<ExitCode> {
  const [name = ""] = given.places;
  const { dropOwnServer, OWN } = await import("@harness/importers");
  // A name that is not there is refused by the importer itself, with exit code 2.
  await dropOwnServer(kernel.appHome, name);
  output.result({ name, path: OWN.servers }, () => `✓ ${name} is taken out of ${OWN.servers}`);
  return EXIT.success;
}

/**
 * A server that the check refuses, or a name that is there already, is a request that is not right: exit 2 with the reason. The reasons
 * name what is wrong, a variable or a part of the address, and the tests hold that no value of a credential is among them.
 */
export function asRequest(error: unknown, name: string, file: string): unknown {
  const { code, message } = (error ?? {}) as { code?: unknown; message?: unknown };
  if (code === "ERR_MCP_SETTINGS" && typeof message === "string") return new UsageError(message);
  if (code === "ERR_EXISTS")
    return new UsageError(`${file} has a server ${name} by now. Add --replace to change it`);
  return error;
}

/** `VARIABLE=NAME` of a stored key. Nothing of a wrong one is repeated: it may be the key itself. */
function keysOf(pairs: readonly string[]): Record<string, string> {
  const all = pairs.map((pair) => pair.split("="));
  if (all.some(({ length }) => length !== 2))
    throw new UsageError(
      "a program gets a key with --key VARIABLE=NAME, with the NAME of a stored key",
    );
  return Object.fromEntries(all) as Record<string, string>;
}

/** `NAME=VALUE`, split at the first `=`. The value may hold more of them. */
function envOf(pairs: readonly string[]): Record<string, string> {
  return Object.fromEntries(
    pairs.map((pair) => {
      const at = pair.indexOf("=");
      // The pair is not repeated: it may be a key that was typed in the wrong place.
      if (at <= 0) throw new UsageError("--env takes NAME=VALUE, with the name before the first =");
      return [pair.slice(0, at), pair.slice(at + 1)];
    }),
  );
}
