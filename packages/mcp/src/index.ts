/** Public surface of @harness/mcp (plan H4, "Code intelligence and MCP"). */
export type { Fetch } from "./http.ts";
export {
  type Expanded,
  expandMentions,
  type Names,
  namesIn,
  type PromptCommand,
  parsePromptCommand,
  type ResourceName,
} from "./mentions.ts";
export type { ProgramEnd } from "./program.ts";
export { McpServers, type McpServersOptions, type ServerStatus } from "./servers.ts";
export {
  DEFAULT_SERVER_LIMITS,
  type HttpSettings,
  isSecretName,
  type ProgramSettings,
  type ServerLimits,
  type ServerSettings,
  settingsFrom,
} from "./settings.ts";
export { MCP_CALL, type Refused } from "./tools.ts";
