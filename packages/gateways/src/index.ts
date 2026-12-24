/** Public surface of @harness/gateways: the message shapes, the core path, the outbox worker and the mock transport (plan §13). */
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
export { isLoopbackUrl, MockTransport, type MockTransportOptions } from "./core/mock-transport.ts";
export { type GatewayMode, gatewayModeOf } from "./core/mode.ts";
export { enqueueReply, replyKey, targetOf } from "./core/outbox.ts";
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
export { switchOf } from "./core/switch.ts";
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
export { type LocalApi, type LocalApiOptions, startLocalApi } from "./openai/server.ts";
export { createToken, digestOf, loadDigest, TOKEN_PREFIX, tokenMatches } from "./openai/token.ts";
export { checkHooks, type HookConfig } from "./webhooks/config.ts";
export {
  MOST_BYTES as WEBHOOK_MOST_BYTES,
  startWebhooks,
  type WebhookOptions,
  type WebhookServer,
} from "./webhooks/receiver.ts";
export { heldKeys, type KeySource, kernelKeySource } from "./webhooks/secret.ts";
export {
  keyOf,
  type SignedRequest,
  sign,
  TOLERANCE_SECONDS,
  verify,
} from "./webhooks/signature.ts";
