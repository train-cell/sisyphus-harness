/**
 * The MCP servers with an address at which the person has signed in (plan M8.2, H12), or for which they have named a stored key (D212), and
 * the programs that get one (D213). Their messages go through the kernel, which has the token and the key: this process never sees them.
 */
import { readOwn, readProject } from "@harness/importers";
import {
  type Fetch,
  type HeldPrograms,
  type HttpSettings,
  type NamedKey,
  requestFor,
} from "@harness/mcp";
import { BRAND, type KernelClient } from "@harness/protocol";
import { carriedMessage, type RunGrant } from "@harness/runtime";
import { lineTo, ToolError } from "@harness/tools";
import { codeOf } from "../cause.ts";

/** Those with an address, as a run of this project has them: a server of the person hides the project's with the same name. */
export async function httpServers(root: string, appHome: string): Promise<readonly HttpSettings[]> {
  const [project, own] = [await readProject(root), await readOwn(appHome)];
  const mine = new Set(own.servers.map(({ settings }) => settings.name));
  return [...own.servers, ...project.servers.filter(({ settings }) => !mine.has(settings.name))]
    .map(({ settings }) => settings)
    .filter((settings) => settings.kind === "http");
}

interface WayOptions {
  readonly system: KernelClient;
  readonly appHome: string;
  readonly grant: RunGrant;
  readonly note: (line: string) => void;
}

/** Refuses a key that is not there before anybody is asked about it. */
async function mustBeStored(system: KernelClient, server: string, key: string): Promise<void> {
  if ((await system.call("trust.secret_status", { name: key })).is_set) return;
  const why = `the server ${server} wants your key ${key}, and none is stored under this name: ${BRAND.command} key set ${key}`;
  throw new ToolError("ERR_MCP_KEY", why, "none");
}

/** A program that prints a key can ask the person for a finger, and the kernel waits for that when it starts a server. */
const START_MS = 60_000;

/** The programs of servers that get stored keys (D213). The kernel starts them with the yes of the person, and this process has only their pipes. */
export const programsOfRun = ({
  system,
  appHome,
  grant,
}: Omit<WayOptions, "note">): HeldPrograms => ({
  check: async ({ name, keys = {} }) => {
    for (const key of Object.values(keys)) await mustBeStored(system, name, key);
  },
  start: (settings, approval_id) => {
    const { run_id, lease_epoch } = grant.run;
    const wish = { run_id, lease_epoch, request: requestFor(settings), approval_id };
    return lineTo({
      ...{ appHome, runId: run_id, speaker: system },
      begin: (speaker) => speaker.call("mcp.open_program", wish, { deadlineMs: START_MS }),
    });
  },
});

/** How a run reaches a server. It is asked at each connection, so a sign-in counts from the next one on. Null: directly, as nobody. */
export const wayOfRun =
  ({ system, note, ...run }: WayOptions) =>
  async ({ name, url, headers = {}, key }: HttpSettings): Promise<Fetch | null> => {
    const alone = (what: string) => {
      if (Object.keys(headers).length > 0)
        note(`the headers of the server ${name} in its file do not go along with your ${what}`);
    };
    if (key !== undefined) {
      await mustBeStored(system, name, key.name);
      alone("key");
      return throughKernel(run, name, url, key);
    }
    const { servers } = await system.call("mcp.sign_ins", {});
    if (!servers.some(({ server, resource }) => server === name && resource === url)) return null;
    alone("sign-in there");
    return throughKernel(run, name, url);
  };

/** What a message may say of itself. The kernel refuses every other header and writes its own. */
const SENT = ["accept", "last-event-id", "mcp-protocol-version", "mcp-session-id"];

function throughKernel(
  run: { readonly appHome: string; readonly grant: RunGrant },
  server: string,
  resource: string,
  key?: NamedKey,
): Fetch {
  return async (input, init = {}) => {
    const url = input instanceof Request ? input.url : String(input);
    // The token and the key are for one address, and the connection asks for no other one.
    if (new URL(url).href !== new URL(resource).href)
      throw new ToolError("ERR_MCP_ADDRESS", "this is not the address of the server", "none");
    const { method = "GET", body = null, signal } = init;
    if (body !== null && typeof body !== "string")
      throw new TypeError("a message to a server is a text");
    const headers = [...new Headers(init.headers)]
      .filter(([name]) => SENT.includes(name))
      .map(([name, value]) => ({ name, value }));
    try {
      return await carriedMessage({
        ...run,
        ...(signal == null ? {} : { signal }),
        message: {
          ...{ server, resource, way: method, headers, body: body ?? "" },
          ...(key === undefined ? {} : { key }),
        },
      });
    } catch (error) {
      if (codeOf(error) !== "ERR_SIGN_IN_NEEDED") throw error;
      throw new ToolError(
        "ERR_MCP_SIGN_IN",
        `your sign-in at ${server} is over. Sign in again: ${BRAND.command} mcp signin ${server}`,
        "none",
      );
    }
  };
}
