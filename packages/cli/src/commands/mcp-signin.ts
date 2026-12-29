/**
 * `mcp signin` and `mcp signout`: the person signs in at a server of tools that wants that (plan M8.2, H4, H12). The person sees who takes
 * part before anybody is told anything, signs in on a page of their browser, and the kernel keeps what comes back: no run, no file and no
 * word on the screen has a token.
 */
import type { HttpSettings } from "@harness/mcp";
import { BRAND } from "@harness/protocol";
import { byForm, oneLine, visible } from "@harness/tools";
import { numberOf, textOf } from "../arguments.ts";
import { askYes } from "../ask.ts";
import type { Command, Invocation } from "../command.ts";
import { PersonNeeded, UsageError } from "../errors.ts";
import { EXIT, type ExitCode } from "../exit.ts";
import { hasPerson } from "../io.ts";
import { chooseProject } from "../work/choose.ts";
import { httpServers } from "../work/signed-in.ts";
import { ASKED_FOR } from "./key.ts";

const NOTHING = "nobody was told anything, and nothing has changed";

export const mcpSignIn: Command = {
  name: "mcp signin",
  places: ["NAME?"],
  options: {
    project: { type: "string", short: "C" },
    "client-id": { type: "string" },
    scope: { type: "string" },
    port: { type: "string" },
  },
  aboutKeys: ASKED_FOR,
  summary: "sign in at an MCP server that wants that, or see where you have signed in",
  help: `Shows who takes part, asks you, and gives you the address of a page. Open it in the browser of this computer and sign in there within five
minutes. The kernel keeps the token, renews it, and adds it only to messages to this one address. No run and no file has it.
Without NAME: where you have signed in.
  -C, --project DIR   the project whose servers count beside your own (the folder you are in)
  --client-id ID      the name under which that place knows this program, where programs have to be registered by hand
  --scope WORDS       ask for these rights and not for those that the server names
  --port N            the port of this computer to which the page comes back, where it has to be registered. Else a free one`,
  run: signInAt,
};

export const mcpSignOut: Command = {
  name: "mcp signout",
  places: ["NAME"],
  options: {},
  aboutKeys: ASKED_FOR,
  summary: "forget the sign-in at an MCP server",
  help: "The kernel forgets the token. The place that gave it still knows it: end it there too, in the settings of your account.",
  async run({ given, output, kernel }) {
    const [name = ""] = given.places;
    const owner = await kernel.owner();
    const { servers } = await owner.call("mcp.sign_ins", {});
    const mine = servers.filter(({ server }) => server === name);
    if (mine.length === 0) throw new UsageError(`you have not signed in at ${quoted(name)}`);
    for (const { resource } of mine) await owner.call("mcp.sign_out", { server: name, resource });
    output.result({ server: name, is_signed_in: false }, () => `✓ the sign-in at ${name} is gone`);
    return EXIT.success;
  },
};

const quoted = (name: string): string => `"${oneLine(byForm(visible(name)), 80)}"`;

async function signInAt(invocation: Invocation): Promise<ExitCode> {
  const { given, io, output, kernel, look } = invocation;
  const [name] = given.places;
  if (name === undefined) return list(invocation);
  const { ref } = await chooseProject(invocation, textOf(given, "project"), "");
  const server = await serverNamed(name, ref.root, kernel.appHome);
  const port = numberOf(given, "port") ?? server.signIn?.port;
  if (port !== undefined && (port < 1 || port > 65_535))
    throw new UsageError("--port is from 1 to 65535");
  if (!hasPerson(io)) throw new PersonNeeded("a sign-in needs you at a terminal, and a browser");
  const owner = await kernel.owner();
  const clientId = textOf(given, "client-id") ?? server.signIn?.clientId;
  const scope = textOf(given, "scope") ?? server.signIn?.scope;
  // Only here: every other command would start slower by it.
  const [{ signIn }, { companyFetch }] = await Promise.all([
    import("@harness/mcp/sign-in"),
    import("../work/company-fetch.ts"),
  ]);
  const result = await signIn({
    ...{ server: server.name, url: server.url, clientName: BRAND.name, signal: io.interrupted },
    fetch: companyFetch(kernel.appHome),
    ...(clientId === undefined ? {} : { clientId }),
    ...(scope === undefined ? {} : { scope }),
    ...(port === undefined ? {} : { port }),
    async approve({ server: at, page, issuer, scopes, registers }) {
      const said = (words: string) => oneLine(byForm(visible(words)), 400);
      output.note(`The server   ${said(at)}`);
      output.note(`You sign in  ${said(page)}`);
      output.note(`Token from   ${said(issuer)}`);
      output.note(
        `Rights       ${scopes.length === 0 ? "the server names none" : said(scopes.join(", "))}`,
      );
      if (registers)
        output.note(
          look.quiet(`· ${BRAND.name} tells that place its name first, and nothing else`),
        );
      return askYes(io, "Sign in there?", NOTHING);
    },
    show(address) {
      output.note("Open this address in the browser of this computer:");
      output.note(visible(address));
      output.note(look.quiet("· waiting for you. Ctrl-C ends it"));
    },
  });
  if (result === null) {
    output.result({ server: name, is_signed_in: false, needs_sign_in: false }, () =>
      look.quiet(`${name} takes messages without a sign-in`),
    );
    return EXIT.success;
  }
  await owner.call("mcp.sign_in", result);
  output.result({ server: name, is_signed_in: true }, () => `✓ you are signed in at ${name}`);
  return EXIT.success;
}

async function serverNamed(name: string, root: string, appHome: string): Promise<HttpSettings> {
  const found = (await httpServers(root, appHome)).find((one) => one.name === name);
  if (found !== undefined) return found;
  throw new UsageError(
    `there is no MCP server with an address that is named ${quoted(name)} here. ${BRAND.command} servers shows them`,
  );
}

async function list({ output, kernel, look }: Invocation): Promise<ExitCode> {
  const { servers } = kernel.hasHome
    ? await (await kernel.system()).call("mcp.sign_ins", {})
    : { servers: [] };
  output.result({ servers }, () =>
    servers.length === 0
      ? "You have signed in at no MCP server."
      : servers
          .map(({ server, resource, issuer }) =>
            [server, new URL(resource).origin, look.quiet(`token from ${issuer}`)].join("  "),
          )
          .join("\n"),
  );
  return EXIT.success;
}
