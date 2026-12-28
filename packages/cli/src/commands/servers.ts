/**
 * `servers add` and `servers remove`: an MCP server that the person names goes into `config/mcp.json` of the app folder, the file that a
 * run reads by hand as well (plan M1.9). The check is the one that a run makes of a server that it reads: a credential is refused, and the
 * file stays private. Nothing is started here, and a run asks before it uses the server.
 */
import { BRAND } from "@harness/protocol";
import { textOf } from "../arguments.ts";
import type { Command, Invocation } from "../command.ts";
import { UsageError } from "../errors.ts";
import { EXIT, type ExitCode } from "../exit.ts";

const run = BRAND.command;

export const serversAdd: Command = {
  name: "servers add",
  places: ["NAME", "COMMAND..."],
  options: {
    address: { type: "string" },
    env: { type: "string", multiple: true },
    replace: { type: "boolean" },
  },
  summary: "add an MCP server of your own: a program after --, or an address with --address",
  help: `NAME is the name that the tools of the server get: letters, digits, dashes and underscores, like docs-2.
  ${run} servers add docs -- npx -y docs-server --port 3
  ${run} servers add web --address https://docs.example/mcp

  --address URL   an address that starts with https (or with http on this computer only). Not with a COMMAND
  --env NAME=VALUE  a variable for the program, can be given more than once. A name that looks like a key is refused
  --replace       changes a server that has this name already. Without it a name that is there is refused

Nothing is started and nothing is asked now. A run asks before it uses the server. A key never goes into this file:
a server that needs one is refused, and nothing is written.`,
  run: add,
};

export const serversRemove: Command = {
  name: "servers remove",
  places: ["NAME"],
  options: {},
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
  const settings: Record<string, unknown> =
    address === undefined
      ? {
          command: command[0],
          ...(command.length > 1 ? { args: command.slice(1) } : {}),
          ...(env.length > 0 ? { env: envOf(env) } : {}),
        }
      : { type: "http", url: address };
  const { setOwnServer, OWN } = await import("@harness/importers");
  try {
    await setOwnServer(kernel.appHome, name, settings, { replaces });
  } catch (error) {
    throw asRequest(error, name, OWN.servers);
  }
  output.result(
    {
      name,
      kind: address === undefined ? "stdio" : "http",
      path: OWN.servers,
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
