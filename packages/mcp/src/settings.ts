/**
 * What the user has said about a server (plan H4). Everything that decides about rights is here and comes from the user:
 * which tools the run may use, and which of them only read. What a server says about itself changes nothing of that.
 */
import { type McpOAuthConfig, validateMcpServerConfig } from "@earendil-works/pi-mcp";
import { isLoopback, thisComputer, WRITE_IT_SO } from "@harness/runtime";
import { type ActionRequest, byForm, ToolError } from "@harness/tools";

export interface ServerLimits {
  /** From the start of the program to its answer to the first message. */
  readonly connectMs: number;
  readonly listMs: number;
  readonly callMs: number;
  /** After it was asked to end, until it is killed. */
  readonly stopMs: number;
  readonly messageBytes: number;
  /** What is kept of one result. */
  readonly outputBytes: number;
  readonly tools: number;
  /** Lines that are no message, or answers that nobody asked for, until the server is stopped. */
  readonly defects: number;
  /** Messages that nobody asked for, in one second. */
  readonly notices: number;
  /** How often it is started again after it ended, without one good answer in between. */
  readonly restarts: number;
}

export const DEFAULT_SERVER_LIMITS: ServerLimits = {
  connectMs: 20_000,
  listMs: 20_000,
  callMs: 60_000,
  stopMs: 1_000,
  messageBytes: 4 << 20,
  outputBytes: 1 << 20,
  tools: 200,
  defects: 20,
  notices: 500,
  restarts: 3,
};

interface CommonSettings {
  readonly name: string;
  /** The tools of the server that a run may use, by their names there. Without it all of them. */
  readonly tools?: readonly string[];
  /** The tools that change nothing, as the user knows. Every other one counts as a change. */
  readonly readsOnly?: readonly string[];
  readonly limits?: Partial<ServerLimits>;
}

export interface ProgramSettings extends CommonSettings {
  readonly kind: "stdio";
  readonly command: string;
  readonly args?: readonly string[];
  /** Added to the clean environment. No credentials. */
  readonly env?: Readonly<Record<string, string>>;
}

export interface HttpSettings extends CommonSettings {
  readonly kind: "http";
  readonly url: string;
  /** Added to every request. No credentials. */
  readonly headers?: Readonly<Record<string, string>>;
  /** For a sign-in there: what the person would else say to `mcp signin` each time. */
  readonly signIn?: SignInSettings;
}

export interface SignInSettings {
  readonly clientId?: string;
  readonly scope?: string;
  readonly port?: number;
}

export type ServerSettings = ProgramSettings | HttpSettings;

const NAME = /^[A-Za-z0-9](?:[A-Za-z0-9_-]{0,30}[A-Za-z0-9])?$/;
/** Whether a variable, a header or a part of an address with this name may hold a credential. `KEYBOARD` counts too: it costs little. */
export const isSecretName = (name: string): boolean =>
  /key|token|secret|passw|credential|auth|cookie|bearer/i.test(name);
/** An argument whose value is a credential: `--token=x`, or `--token` with the value after it. */
const SECRET_ARGUMENT =
  /^--?(?:[a-z0-9-]+-)?(?:token|secret|password|passwd|credentials?|(?:api-?)?key)(=.+)?$/i;

/** Throws `ERR_MCP_SETTINGS` with the reason, before anything is started. */
export function checkSettings(settings: ServerSettings): void {
  const refuse = (why: string): never => {
    throw new ToolError(
      "ERR_MCP_SETTINGS",
      `the MCP server ${JSON.stringify(settings.name)} ${why}`,
      "none",
    );
  };
  if (!NAME.test(settings.name) || settings.name.includes("__"))
    refuse("has a name that cannot be used");
  for (const [name, value] of Object.entries(settings.limits ?? {})) {
    if (!Number.isSafeInteger(value) || value < 0) refuse(`has no usable limit ${name}`);
  }
  if (settings.kind === "stdio") {
    const words = [settings.command, ...(settings.args ?? [])];
    if (settings.command.trim() === "" || words.some((word) => word.includes("\0")))
      refuse("has no usable command");
  } else {
    const why = addressProblem(settings.url);
    if (why !== null) refuse(why);
  }
  // Settings are stored as plain text, and credentials never are (Appendix B).
  const where = credentialIn(settings);
  if (where !== null)
    refuse(`has a credential in its settings (${where}). It would be stored as plain text`);
}

/** Where a credential stands, by the word before it or by its own form. Never the credential itself. */
function credentialIn(settings: ServerSettings): string | null {
  const isProgram = settings.kind === "stdio";
  const named = Object.entries((isProgram ? settings.env : settings.headers) ?? {});
  const found = named.find(([name, value]) => isSecretName(name) || byForm(value) !== value);
  if (found !== undefined) return byForm(found[0]);
  if (!isProgram) return byForm(settings.url) === settings.url ? null : "its address";
  const words = [settings.command, ...(settings.args ?? [])];
  const at = words.findIndex((word, index) => {
    const next = words[index + 1];
    const given = SECRET_ARGUMENT.exec(word);
    const isNamed = given !== null && (given[1] !== undefined || next?.startsWith("-") === false);
    return isNamed || byForm(word) !== word;
  });
  return at === -1 ? null : `argument ${at}`;
}

function addressProblem(address: string): string | null {
  const url = URL.canParse(address) ? new URL(address) : null;
  if (url === null || !["http:", "https:"].includes(url.protocol)) return "has no usable address";
  if (url.username !== "" || url.password !== "") return "has a password in its address";
  if ([...url.searchParams.keys()].some((name) => isSecretName(name)))
    return "has a credential in its address. It would be stored as plain text";
  if (thisComputer(url.hostname) === "other")
    return `has an address that not everybody reads the same way: ${WRITE_IT_SO}`;
  const isOpen = url.protocol === "http:" && !isLoopback(url.hostname);
  return isOpen ? "is on another computer and needs https" : null;
}

/** What the kernel is asked, for the start of the server and for each of its calls. */
export function requestFor(settings: ServerSettings): ActionRequest {
  if (settings.kind === "stdio") {
    return {
      permission: "process_exec",
      tool_class: "mcp",
      command: { argv: [settings.command, ...(settings.args ?? [])] },
    };
  }
  const url = new URL(settings.url);
  const port = url.port === "" ? (url.protocol === "http:" ? "80" : "443") : url.port;
  return { permission: "network_connect", tool_class: "mcp", target: `${url.hostname}:${port}` };
}

/** One entry of the `mcpServers` form that MCP clients share. What this client cannot do is refused and not left out. */
export function settingsFrom(name: string, entry: unknown): ServerSettings | null {
  const refuse = (why: string): never => {
    throw new ToolError(
      "ERR_MCP_SETTINGS",
      `the MCP server ${JSON.stringify(name)} ${why}`,
      "none",
    );
  };
  const found = validateMcpServerConfig(name, entry);
  if (found.kind === "invalid") return refuse(`has wrong settings: ${found.error}`);
  if (found.config.enabled === false) return null;
  const { timeout } = found.config;
  const limits = typeof timeout === "number" ? { limits: { callMs: timeout } } : {};
  if (found.kind === "stdio") {
    const { command, args, env, cwd } = found.config;
    if (cwd !== undefined) refuse("wants a folder of its own. It starts in the project");
    const settings: ServerSettings = {
      kind: "stdio",
      name,
      command,
      ...(args === undefined ? {} : { args }),
      ...(env === undefined ? {} : { env }),
      ...limits,
    };
    checkSettings(settings);
    return settings;
  }
  const { url, headers, oauth } = found.config;
  const signIn = oauth === undefined ? null : signInOf(oauth, refuse);
  const settings: ServerSettings = {
    kind: "http",
    name,
    url,
    ...(headers === undefined ? {} : { headers }),
    ...(signIn === null ? {} : { signIn }),
    ...limits,
  };
  checkSettings(settings);
  return settings;
}

/** The member `oauth`, as other clients have it too. */
function signInOf(
  { clientId, scope, callbackPort: port, clientRegistration = "auto", ...others }: McpOAuthConfig,
  refuse: (why: string) => never,
): SignInSettings {
  if (others.clientSecret !== undefined)
    refuse("has a secret in its file. It would be stored as plain text");
  const [other] = clientRegistration === "cimd" ? ["clientRegistration"] : Object.keys(others);
  if (other !== undefined)
    refuse(`has oauth.${other} in its file, which this program does not know`);
  return {
    ...(clientId === undefined ? {} : { clientId }),
    ...(scope === undefined ? {} : { scope }),
    ...(port === undefined ? {} : { port }),
  };
}
