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
  /** The person has it in their own file. Whoever reads the file says so, and no entry can. Only then a rule of theirs allows a call. */
  readonly isOwn?: boolean;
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
  /** Variables that get a stored key of the person, each with the name of the key. The kernel starts such a program, and nobody else has the key. */
  readonly keys?: Readonly<Record<string, string>>;
}

export interface HttpSettings extends CommonSettings {
  readonly kind: "http";
  readonly url: string;
  /** Added to every request. No credentials. */
  readonly headers?: Readonly<Record<string, string>>;
  /** For a sign-in there: what the person would else say to `mcp signin` each time. */
  readonly signIn?: SignInSettings;
  /** A stored key of the person. Its messages go through the kernel, which adds it. */
  readonly key?: NamedKey;
}

/** The name of a stored key, and the header in which it goes. Without a header: `Authorization: Bearer`. Never the key itself. */
export interface NamedKey {
  readonly name: string;
  readonly header?: string;
}

export interface SignInSettings {
  readonly clientId?: string;
  readonly scope?: string;
  readonly port?: number;
}

export type ServerSettings = ProgramSettings | HttpSettings;

/** As the kernel takes the name of a key. */
const KEY_NAME = /^[a-z0-9][a-z0-9._-]{0,63}$/;
/** Twenty signs without a break and a digit among them, or the groups of a UUID. Nobody calls a key so, and many keys look so. */
const LIKE_A_KEY = /(?=[a-z]*\d)[a-z0-9]{20,}|[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}/i;
const isKeyName = (name: unknown): name is string =>
  typeof name === "string" &&
  KEY_NAME.test(name) &&
  !LIKE_A_KEY.test(name) &&
  byForm(name) === name;
/** Headers that say where a message goes or where it ends, and those that each message has. The kernel refuses them too, and it decides. */
const NOT_FOR_KEYS = [
  ...["connection", "content-length", "content-type", "cookie", "expect", "host", "te"],
  ...["proxy-authorization", "transfer-encoding", "upgrade", "accept", "last-event-id"],
  ...["mcp-protocol-version", "mcp-session-id"],
];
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
      // The kernel reads in the file of the person which keys the program of this server gets.
      ...(settings.keys === undefined ? {} : { target: settings.name }),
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
  // A member of our own. The library keeps what it does not know.
  const given = found.config as { readonly key?: unknown; readonly keys?: unknown };
  const limits = typeof timeout === "number" ? { limits: { callMs: timeout } } : {};
  if (found.kind === "stdio") {
    const { command, args, env, cwd } = found.config;
    if (given.key !== undefined)
      refuse("is a program, and `key` is for one with an address. It takes `keys`");
    if (cwd !== undefined) refuse("wants a folder of its own. It starts in the project");
    const settings: ServerSettings = {
      kind: "stdio",
      name,
      command,
      ...(args === undefined ? {} : { args }),
      ...(env === undefined ? {} : { env }),
      ...(given.keys === undefined ? {} : { keys: keysOf(given.keys, env ?? {}, refuse) }),
      ...limits,
    };
    checkSettings(settings);
    return settings;
  }
  if (given.keys !== undefined)
    refuse("has an address, and `keys` is for a program. It takes `key`");
  const { url, headers, oauth } = found.config;
  const signIn = oauth === undefined ? null : signInOf(oauth, refuse);
  const key = given.key === undefined ? null : keyOf(given.key, refuse);
  if (key !== null && signIn !== null)
    refuse("has a key and a sign-in in its file. It gets one of them");
  const settings: ServerSettings = {
    kind: "http",
    name,
    url,
    ...(headers === undefined ? {} : { headers }),
    ...(signIn === null ? {} : { signIn }),
    ...(key === null ? {} : { key }),
    ...limits,
  };
  checkSettings(settings);
  return settings;
}

/** The member `keys`. The kernel checks it too, and it decides. Nothing wrong is repeated here either. */
function keysOf(
  given: unknown,
  env: Readonly<Record<string, string>>,
  refuse: (why: string) => never,
): Readonly<Record<string, string>> {
  const pairs = typeof given === "object" && given !== null ? Object.entries(given) : [];
  if (pairs.length === 0) refuse("has nothing in keys. It takes VARIABLE: NAME of a stored key");
  for (const [variable, name] of pairs) {
    const isKey = LIKE_A_KEY.test(variable) || byForm(variable) !== variable;
    if (isKey || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(variable))
      refuse("has a name in keys that is none for a variable");
    if (["PATH", "HOME", "TMPDIR", "LANG"].includes(variable) || Object.hasOwn(env, variable))
      refuse(`has ${variable} in keys, which has another value already`);
    if (!isKeyName(name))
      refuse(`has no NAME of a stored key for ${variable}. The key itself never goes there`);
  }
  return Object.fromEntries(pairs) as Readonly<Record<string, string>>;
}

/** The member `key`. Whatever is wrong with it is not repeated: somebody can have written the key itself there. */
function keyOf(given: unknown, refuse: (why: string) => never): NamedKey {
  const { name, header, ...others } = (
    typeof given === "object" && given !== null ? given : {}
  ) as Partial<Record<string, unknown>>;
  if (!isKeyName(name))
    return refuse("has no NAME of a stored key in key.name. The key itself never goes there");
  if (Object.keys(others).length > 0) return refuse("has more in key than a name and a header");
  if (header === undefined) return { name };
  if (
    typeof header !== "string" ||
    !/^[A-Za-z0-9-]{1,64}$/.test(header) ||
    LIKE_A_KEY.test(header) ||
    byForm(header) !== header ||
    NOT_FOR_KEYS.includes(header.toLowerCase())
  )
    return refuse("has a header in key.header that is none for a key, such as X-API-Key");
  return { name, header };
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
