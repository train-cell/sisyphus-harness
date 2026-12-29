/** Calls of tools of servers for `rules check --call`, with the servers of the person as the kernel reads them (plan §6.2, H4). */
import { lstat, readFile } from "node:fs/promises";
import { join } from "node:path";
import { readOwn } from "@harness/importers";
import { requestFor } from "@harness/mcp";
import type { MethodParams } from "@harness/protocol";
import { UsageError } from "../errors.ts";

type Request = MethodParams["trust.check_permission"]["request"];

export interface AskedCalls {
  readonly requests: readonly Request[];
  /** The servers that they are about, as a file for the kernel that judges, with the rights that the one of the person has. Null without a call. */
  readonly servers: { readonly text: string; readonly mode: number } | null;
}

export const NO_CALLS: AskedCalls = { requests: [], servers: null };

const FILE = "config/mcp.json";
const FORM = `--call is SERVER/TOOL and then the values as JSON, as in: 'github/create_issue {"repo": "me/mine"}'`;
/** What the kernel compares. The variables of a server are nobody's business here. */
const COMPARED = ["command", "args", "url", "type", "enabled"];

export async function askedCalls(words: readonly string[], appHome: string): Promise<AskedCalls> {
  if (words.length === 0) return NO_CALLS;
  const { servers } = await readOwn(appHome);
  const written = await entriesOf(appHome);
  const shown: Record<string, object> = {};
  const requests = words.map((word): Request => {
    const [, server = "", name = "", values = ""] =
      /^([^/\s]+)\/(\S+)\s*([\s\S]*)$/.exec(word) ?? [];
    if (server === "") throw new UsageError(FORM);
    const found = servers.find(({ settings }) => settings.name === server);
    const entry = written[server];
    if (found === undefined || entry === undefined)
      throw new UsageError(
        `there is no server "${server}" in ${FILE}. A rule about a tool is only for a server of your own`,
      );
    shown[server] = Object.fromEntries(
      Object.entries(entry).filter(([member]) => COMPARED.includes(member)),
    );
    const tool = { server, name, is_own: true, values: valuesIn(values) };
    return { ...requestFor(found.settings), tool };
  });
  const { mode } = await lstat(join(appHome, FILE));
  return { requests, servers: { text: JSON.stringify({ mcpServers: shown }), mode: mode & 0o777 } };
}

type Values = Record<string, never>;

function valuesIn(text: string): Values {
  try {
    const values: unknown = JSON.parse(text.trim() === "" ? "{}" : text);
    if (typeof values === "object" && values !== null && !Array.isArray(values))
      return values as Values;
  } catch {
    // intentionally ignored: the words below say it
  }
  throw new UsageError(`these values are no object of JSON. ${FORM}`);
}

/** The entries as they are written. The kernel reads them so, without the values that the program puts into gaps. */
async function entriesOf(appHome: string): Promise<Readonly<Record<string, object | undefined>>> {
  try {
    const { mcpServers } = JSON.parse(await readFile(join(appHome, FILE), "utf8"));
    return mcpServers ?? {};
  } catch {
    // intentionally ignored: a file that is not there or that the kernel cannot read has no server for it
    return {};
  }
}
