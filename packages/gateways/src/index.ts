/** Public surface of @harness/gateways: the message shapes, the core path, the outbox worker and the mock transport (plan §13). */
export {
  Allowlist,
  type ChannelRules,
  countRefusal,
  type Decision,
  type Refusal,
} from "./core/allow.ts";
export { isOwnEcho, OWN_ID_PREFIX, REPLY_PREFIX } from "./core/echo.ts";
export { GatewayError } from "./core/errors.ts";
export { type AnswerRequest, Gateway, type GatewayOptions, type Outcome } from "./core/gateway.ts";
export { acceptOnce } from "./core/inbound.ts";
export { ReplyLimit } from "./core/limits.ts";
export { isLoopbackUrl, MockTransport, type MockTransportOptions } from "./core/mock-transport.ts";
export { type GatewayMode, gatewayModeOf } from "./core/mode.ts";
export { askOwner, enqueueReply, QUESTIONS, replyKey, targetOf } from "./core/outbox.ts";
export { type ProjectEntry, type Route, routeOf, sessionOf } from "./core/router.ts";
export { splitAnswer } from "./core/split.ts";
export {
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
