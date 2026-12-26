/** Public surface of @harness/gateways: the message shapes, the core path, the outbox worker and the mock transport (plan §13). */

export {
  MOST_BYTES as MOST_VOICE_BYTES,
  VOICE_FLAGS,
  type VoiceFlag,
  VoiceFlags,
  VoiceProgram,
} from "@harness/voice";
export {
  Allowlist,
  type ChannelRules,
  checkRules,
  type Decision,
  type Refusal,
  RefusalCount,
} from "./core/allow.ts";
export { type ChannelParts, type RunningChannel, startChannel } from "./core/channel.ts";
export { isOwnEcho, OWN_ID_PREFIX, REPLY_PREFIX } from "./core/echo.ts";
export { GatewayError } from "./core/errors.ts";
export {
  type AnswerRequest,
  Gateway,
  type GatewayEvent,
  type GatewayOptions,
  type Received,
} from "./core/gateway.ts";
export { keepMessage, messageKey } from "./core/inbound.ts";
export { Lease, type LeaseOptions } from "./core/lease.ts";
export { ReplyLimit } from "./core/limits.ts";
export type { Door, Trouble } from "./core/listen.ts";
export { isLoopbackUrl, MockTransport, type MockTransportOptions } from "./core/mock-transport.ts";
export { type GatewayMode, gatewayModeOf } from "./core/mode.ts";
export { enqueueReply, replyKey, targetOf, waitingRows } from "./core/outbox.ts";
export {
  answerQuestion,
  type OpenQuestion,
  type OwnerAnswer,
  openQuestions,
  QUESTIONS,
} from "./core/questions.ts";
export {
  type Binding,
  type ProjectEntry,
  type Route,
  routeOf,
  type SessionKind,
  sessionOf,
} from "./core/router.ts";
export { splitAnswer } from "./core/split.ts";
export { GATEWAY_FLAGS, isOn } from "./core/switch.ts";
export {
  type ChannelTraits,
  type ChannelTransport,
  type DeliveryResult,
  type InboundMessage,
  type LookupResult,
  type OutboundMessage,
  parseInbound,
  parseOutbound,
  partKey,
} from "./core/types.ts";
export { OutboxWorker, type PassReport, type WorkerOptions } from "./core/worker.ts";
export { AUTOMATIC } from "./openai/chat.ts";
export { ApiError, type ApiErrorParts } from "./openai/errors.ts";
export { type Told, tell } from "./openai/follow.ts";
export type { ApiModel, ApiPorts, TaskWish } from "./openai/ports.ts";
export { type LocalApiOptions, startLocalApi } from "./openai/server.ts";
export { type ApiToken, dropToken, listTokens, makeToken } from "./openai/tokens.ts";
export { checkHooks, type HookConfig, roomOf } from "./webhooks/config.ts";
export {
  MOST_BYTES as WEBHOOK_MOST_BYTES,
  startWebhooks,
  TOLERANCE_SECONDS,
  type WebhookOptions,
} from "./webhooks/receiver.ts";
export { type TakerOptions, takeWebhooks } from "./webhooks/taker.ts";
export {
  OPTIONAL_PORTS,
  type OptionalPort,
  startWhatsapp,
  type WhatsAppChannel,
  type WhatsAppOptions,
} from "./whatsapp/channel.ts";
export { allowApprovals, denyApprovals } from "./whatsapp/device.ts";
export { removePluginFolder } from "./whatsapp/folder.ts";
export { canonicalId } from "./whatsapp/identity.ts";
export {
  connectionKeptAt,
  hasSessionAt,
  type LibraryModule,
  librarySocket,
  pairedNumberAt,
  pairedSessionAt,
} from "./whatsapp/library-socket.ts";
export {
  installCommandOf,
  libraryDirOf,
  libraryEntryOf,
  libraryFolderOf,
  loadSocketLibrary,
  notInstalledOf,
  packageVersionAt,
  SOCKET_LIBRARY,
  SOCKET_VERSION,
  WHATSAPP_FLAG,
} from "./whatsapp/loader.ts";
export {
  type MemoryClient,
  type MemoryHit,
  type MemoryPort,
  memoryPortOf,
  type WaitingNote,
} from "./whatsapp/memory.ts";
export { assertZeroExternalEgress } from "./whatsapp/mock-mode.ts";
export { TRAITS } from "./whatsapp/outgoing.ts";
export { computerZone, type OwnerRules, ownerRulesOf } from "./whatsapp/owner-rules.ts";
export {
  PAIRING_EXIT,
  type PairingOutcome,
  pairSession,
  WAIT,
  waitSecondsOf,
} from "./whatsapp/pair-program.ts";
export {
  PAIR_PROGRAM,
  PAIRING_ENV_KEYS,
  type PairingRun,
  runPairing,
} from "./whatsapp/pairing.ts";
export { pluginFolder } from "./whatsapp/paths.ts";
export {
  type ChangeFacts,
  codeOf,
  type DiffView,
  MAX_DIFF_LINES,
  type MovedChange,
  type MovedStatus,
  type ReviewPort,
  type Ring,
} from "./whatsapp/review.ts";
export {
  type PairingAsk,
  type PairingNext,
  pairingNextOf,
  type SetupPlan,
  type SetupStep,
  setupPlan,
} from "./whatsapp/setup.ts";
export { SocketTransport } from "./whatsapp/socket.ts";
export {
  answerWithTask,
  type PhoneTask,
  type TaskDone,
  type TaskPort,
  taskText,
} from "./whatsapp/task.ts";
export { type Language, languageOf, say } from "./whatsapp/words.ts";
