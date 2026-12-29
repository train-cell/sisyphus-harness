/** Public surface of @harness/mcp (plan H4, "Code intelligence and MCP"). */

export type { HeldPrograms } from "./held.ts";
export type { Fetch } from "./http.ts";
export { type Names, namesIn, type ResourceName, type Start } from "./mentions.ts";
export { NOT_THE_PROJECT, npxSentence, npxWord } from "./npx.ts";
export type { ProgramEnd } from "./program.ts";
export {
  MOST_MESSAGE_BYTES,
  type ServedAnswer,
  type ServedTool,
  type Serving,
  serveTools,
} from "./serve.ts";
export { McpServers, type McpServersOptions, type ServerStatus } from "./servers.ts";
export {
  DEFAULT_SERVER_LIMITS,
  type HttpSettings,
  isSecretName,
  type NamedKey,
  type ProgramSettings,
  requestFor,
  type ServerLimits,
  type ServerSettings,
  settingsFrom,
} from "./settings.ts";
export { MCP_CALL, type Refused } from "./tools.ts";
