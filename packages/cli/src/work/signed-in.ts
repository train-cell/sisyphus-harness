/**
 * The MCP servers with an address at which the person has signed in (plan M8.2, H12). Their messages go through the kernel, which has the
 * token: this process never sees it.
 */
import { readOwn, readProject } from "@harness/importers";
import type { Fetch, HttpSettings } from "@harness/mcp";
import { BRAND, type KernelClient } from "@harness/protocol";
import { carriedMessage, type RunGrant } from "@harness/runtime";
import { ToolError } from "@harness/tools";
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

/** How a run reaches a server. It is asked at each connection, so a sign-in counts from the next one on. Null: directly, as nobody. */
export const wayOfRun =
  ({ system, note, ...run }: WayOptions) =>
  async ({ name, url, headers = {} }: HttpSettings): Promise<Fetch | null> => {
    const { servers } = await system.call("mcp.sign_ins", {});
    if (!servers.some(({ server, resource }) => server === name && resource === url)) return null;
    if (Object.keys(headers).length > 0)
      note(`the headers of the server ${name} in its file do not go along with your sign-in there`);
    return throughKernel(run, name, url);
  };

/** What a message may say of itself. The kernel refuses every other header and writes its own. */
const SENT = ["accept", "last-event-id", "mcp-protocol-version", "mcp-session-id"];

function throughKernel(
  run: { readonly appHome: string; readonly grant: RunGrant },
  server: string,
  resource: string,
): Fetch {
  return async (input, init = {}) => {
    const url = input instanceof Request ? input.url : String(input);
    // The token is for one address, and the connection asks for no other one.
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
        message: { server, resource, way: method, headers, body: body ?? "" },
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
