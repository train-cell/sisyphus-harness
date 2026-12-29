/** Public surface of the WhatsApp plugin, `@harness/gateways/whatsapp`. Only who needs the channel loads it, so the folder can be removed. */
export {
  OPTIONAL_PORTS,
  type OptionalPort,
  startWhatsapp,
  type WhatsAppChannel,
  type WhatsAppOptions,
} from "./channel.ts";
export { actingDevice, allowApprovals, denyApprovals, storedId } from "./device.ts";
export { removePluginFolder } from "./folder.ts";
export { canonicalId } from "./identity.ts";
export {
  connectionKeptAt,
  hasSessionAt,
  type LibraryModule,
  librarySocket,
  pairedNumberAt,
  pairedSessionAt,
} from "./library-socket.ts";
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
} from "./loader.ts";
export { loggedNote, PluginLog, seldomNoted } from "./log.ts";
export {
  type MemoryClient,
  type MemoryHit,
  type MemoryPort,
  memoryPortOf,
  type WaitingNote,
} from "./memory.ts";
export { assertZeroExternalEgress } from "./mock-mode.ts";
export { TRAITS } from "./outgoing.ts";
export {
  computerZone,
  type OwnerRules,
  ownerFileWith,
  ownerRulesOf,
} from "./owner-rules.ts";
export { PagePairing, type PairingShown } from "./page-pairing.ts";
export {
  PAIRING_EXIT,
  type PairingOutcome,
  pairSession,
  WAIT,
  waitSecondsOf,
} from "./pair-program.ts";
export {
  PAIR_PROGRAM,
  PAIRING_ENV_KEYS,
  type PairingRun,
  runPairing,
} from "./pairing.ts";
export { pluginFolder } from "./paths.ts";
export type {
  ChangeFacts,
  DiffView,
  MovedChange,
  MovedStatus,
  NamedChange,
  ReviewPort,
  Ring,
  UndoView,
} from "./review.ts";
export type { Picture, ScreenPort } from "./screen.ts";
export {
  type PairingAsk,
  type PairingNext,
  pairingNextOf,
  type SetupPlan,
  type SetupStep,
  setupPlan,
} from "./setup.ts";
export { SocketTransport } from "./socket.ts";
export {
  answerWithTask,
  type PhoneTask,
  type TaskDone,
  type TaskPort,
  taskText,
} from "./task.ts";
export { type Language, languageOf, say } from "./words.ts";
