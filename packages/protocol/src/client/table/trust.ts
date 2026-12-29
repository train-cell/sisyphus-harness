/** The `trust.*` methods: what one action may do, and the person who is asked about it (trust.rs, plan §6.2, Appendix B). */
import type { ContractTypes } from "../../contracts.generated.ts";
import type { JsonValue } from "../../reader.ts";
import {
  anyJson,
  bool,
  contract,
  int,
  list,
  nullable,
  object,
  oneOf,
  optional,
  str,
} from "../checks.ts";
import { type FilesChange, filesChange } from "./file-change.ts";
import { type NoParams, OWNER, OWNER_SYSTEM, PERSON, type Specs, SYSTEM } from "./shape.ts";

type ApprovalDecision = ContractTypes["ApprovalDecision"];
type ApprovalRecord = ContractTypes["ApprovalRecord"];
type ApprovalStatus = ContractTypes["ApprovalStatus"];
type PermissionName = ContractTypes["PermissionName"];
type Place = ContractTypes["Place"];
type ToolClass = ContractTypes["ToolClass"];

export interface CommandText {
  readonly argv?: string[];
  readonly shell?: string;
}

const commandText = object<CommandText>({
  argv: optional(list(str)),
  shell: optional(str),
});

/** A call of a tool of a server of tools, for the rules of the person about one of its values. */
export interface ServerCall {
  readonly server: string;
  /** As the server names it. */
  readonly name: string;
  /** Whether the run took the server from the file of the person. Without it no rule allows the call, also when a server there has the same name. */
  readonly is_own?: boolean;
  /** Absent when they are too long to be looked at. Then no rule allows the call, and one that refuses or asks is a question. */
  readonly values?: JsonValue;
}

const serverCall = object<ServerCall>({
  server: str,
  name: str,
  is_own: optional(bool),
  values: optional(anyJson),
});

export interface ActionRequest {
  readonly permission: PermissionName;
  readonly tool_class: ToolClass;
  readonly paths?: string[];
  readonly command?: CommandText;
  readonly folder?: string;
  readonly target?: string;
  readonly tool?: ServerCall;
}

export const actionRequest = object<ActionRequest>({
  permission: contract("PermissionName"),
  tool_class: contract("ToolClass"),
  paths: optional(list(str)),
  command: optional(commandText),
  folder: optional(str),
  target: optional(str),
  tool: optional(serverCall),
});

export interface ApprovalAsk {
  readonly run_id: string;
  readonly lease_epoch: number;
  readonly request: ActionRequest;
  readonly wall_ms?: number;
  /** A question about a job (M1.8): its yes is a yes to a job, and to no command. */
  readonly background?: boolean;
  /** What a tool is about to do to the files of the request (D240). */
  readonly change?: FilesChange;
  readonly life_ms?: number;
  readonly device_id?: string;
}

const approvalAsk = object<ApprovalAsk>({
  run_id: contract("Id"),
  lease_epoch: int,
  request: actionRequest,
  wall_ms: optional(int),
  background: optional(bool),
  change: optional(filesChange),
  life_ms: optional(int),
  device_id: optional(contract("Id")),
});

/** The yes to a change of files, or to read some, right before the tool does it. The change has only its digests here. */
export interface ApprovalUse {
  readonly run_id: string;
  readonly lease_epoch: number;
  readonly request: ActionRequest;
  readonly change?: FilesChange;
  readonly approval_id: string;
}

const approvalUse = object<ApprovalUse>({
  run_id: contract("Id"),
  lease_epoch: int,
  request: actionRequest,
  change: optional(filesChange),
  approval_id: contract("Id"),
});

export interface ApprovalUsed {
  readonly approval_id: string;
}

const approvalUsed = object<ApprovalUsed>({ approval_id: str });

export interface ApprovalQuestion {
  readonly approval: ApprovalRecord;
  readonly short_code: string;
  readonly owner_devices: string[];
}

/** The word in the scopes of a question that is about a change of the harness itself (D67). */
const CHANGE = "harness_change";

/** The change of the harness that a question is about, or null when it is about something else. Such a question belongs to no run. */
export function askedChange({ scopes, payload }: ApprovalRecord): string | null {
  if (!scopes.some((scope) => scope === CHANGE)) return null;
  const { change } = payload as { change?: { candidate_id?: unknown } };
  return typeof change?.candidate_id === "string" ? change.candidate_id : null;
}

/** The first scope of the question about a job that a run proposes (`JOB` in the kernel). */
export const PROPOSED_JOB = "cron_proposal";

/**
 * Whether a question is about a proposed job that works, with rights and costs of its own, and does not only send a text. Its yes is given at the
 * computer, where the whole job is shown: the kernel refuses the one of a device (`ERR_ASKS_FOR_RIGHTS`).
 */
export function isWorkingJob({ scopes, payload }: Pick<ApprovalRecord, "scopes" | "payload">) {
  const { does } = payload as { does?: { kind?: unknown } | null };
  return scopes[0] === PROPOSED_JOB && does?.kind !== "remind";
}

export const approvalQuestion = object<ApprovalQuestion>({
  approval: contract("ApprovalRecord"),
  short_code: str,
  owner_devices: list(str),
});

/**
 * Who gave an answer, as the connection had proved it: the owner, or a paired device by its ID. `system` is the automatic review, which
 * is no person.
 */
export interface Answerer {
  readonly kind: "owner" | "device" | "channel" | "system";
  readonly id: string;
}

const answerer = object<Answerer>({
  kind: oneOf("owner", "device", "channel", "system"),
  id: str,
});

/** The model that said yes instead of a person, and why. */
export interface ReviewNote {
  readonly model: string;
  readonly reason: string;
}

const reviewNote = object<ReviewNote>({ model: str, reason: str });

/** A file that a command names, as an approval binds it: the SHA-256 of its content, or why there is none. */
export interface NamedFile {
  readonly name: string;
  readonly content: string;
}

const namedFile = object<NamedFile>({ name: str, content: str });

/** The same file as the kernel shows it to whoever reads the action. `runs`: the command starts it, so the rules have read it too. */
export interface JudgedFile extends NamedFile {
  readonly runs: boolean;
}

const judgedFile = object<JudgedFile>({ name: str, content: str, runs: bool });

/** A yes of the automatic review to one command. The kernel judges the action again and refuses what only a person may answer. */
export interface ReviewYes {
  readonly run_id: string;
  readonly lease_epoch: number;
  readonly request: ActionRequest;
  readonly wall_ms?: number;
  /** The files of the command as the review has read them. */
  readonly files: NamedFile[];
  readonly model: string;
  readonly reason: string;
}

const reviewYes = object<ReviewYes>({
  run_id: contract("Id"),
  lease_epoch: int,
  request: actionRequest,
  wall_ms: optional(int),
  files: list(namedFile),
  model: contract("ModelId"),
  reason: str,
});

/** An answer that was given in a run, and who gave it: the owner, or a device in the place of the owner. */
export interface GivenAnswer {
  readonly approval_id: string;
  readonly summary: string;
  readonly status: ApprovalStatus;
  /** Null when the answer is from before the approvals kept it. */
  readonly answered_by: Answerer | null;
  readonly surface: string | null;
  readonly used_at: string | null;
  /** Null when a person has answered. */
  readonly review: ReviewNote | null;
}

const givenAnswer = object<GivenAnswer>({
  approval_id: str,
  summary: str,
  status: contract("ApprovalStatus"),
  answered_by: nullable(answerer),
  surface: nullable(str),
  used_at: nullable(str),
  review: nullable(reviewNote),
});

/**
 * What waits for a person in a run and what people have answered, for `run.review`. A row that was changed is named and is never
 * shown as a question or an answer.
 */
export interface WaitingApprovals {
  readonly questions: ApprovalQuestion[];
  readonly answers: GivenAnswer[];
  readonly tampered: string[];
  /** Why the approvals cannot be read, or null. */
  readonly fault: string | null;
}

export const waitingApprovals = object<WaitingApprovals>({
  questions: list(approvalQuestion),
  answers: list(givenAnswer),
  tampered: list(str),
  fault: nullable(str),
});

/** Every question that waits for a person now, of all runs. */
export interface OpenQuestions {
  readonly questions: ApprovalQuestion[];
  readonly tampered: string[];
  readonly fault: string | null;
}

const openQuestions = object<OpenQuestions>({
  questions: list(approvalQuestion),
  tampered: list(str),
  fault: nullable(str),
});

export interface ApprovalAnswer {
  readonly approval_id: string;
  readonly status: ApprovalStatus;
  readonly decision_revision: number;
  readonly answered_by: Answerer;
}

const approvalAnswer = object<ApprovalAnswer>({
  approval_id: str,
  status: contract("ApprovalStatus"),
  decision_revision: int,
  answered_by: answerer,
});

export interface PermissionAsk {
  readonly run_id: string;
  readonly request: ActionRequest;
  /** The answer has the files of the command too. */
  readonly files?: boolean;
}

const permissionAsk = object<PermissionAsk>({
  run_id: contract("Id"),
  request: actionRequest,
  files: optional(bool),
});

export interface PermissionAnswer {
  readonly verdict: "allow" | "ask" | "deny";
  readonly reason: string;
  readonly rule_id: string;
  readonly ring: "ring_2b" | "ring_3" | "ring_0" | null;
  readonly answered_by: "review" | "person" | null;
  readonly policy_version: string;
  /** Only when somebody has asked for them, and never about what is refused. */
  readonly files?: JudgedFile[];
  /** Together with the files: the command changes none of them, and its sandbox has no place to write unless somebody was asked about it. */
  readonly only_reads?: boolean;
}

const permissionAnswer = object<PermissionAnswer>({
  verdict: oneOf("allow", "ask", "deny"),
  reason: str,
  rule_id: str,
  ring: nullable(oneOf("ring_2b", "ring_3", "ring_0")),
  answered_by: nullable(oneOf("review", "person")),
  policy_version: str,
  files: optional(list(judgedFile)),
  only_reads: optional(bool),
});

export interface PathRef {
  readonly path: string;
}

const pathRef = object<PathRef>({
  path: str,
});

export interface Ring0Answer {
  readonly is_ring0: boolean;
  readonly checkout: string | null;
  readonly unclear: string | null;
}

const ring0Answer = object<Ring0Answer>({
  is_ring0: bool,
  checkout: nullable(str),
  unclear: nullable(str),
});

export interface DevicePairing {
  readonly invitation?: string;
  readonly name?: string;
  readonly device_id?: string;
  readonly acts_for_owner?: boolean;
}

const devicePairing = object<DevicePairing>({
  invitation: optional(str),
  name: optional(str),
  device_id: optional(contract("Id")),
  acts_for_owner: optional(bool),
});

export interface DeviceInvitation {
  readonly code: string;
  readonly expires_at: string;
}

const deviceInvitation = object<DeviceInvitation>({
  code: str,
  expires_at: str,
});

export interface PairedDevice {
  readonly device_id: string;
  readonly name: string;
  readonly paired_at: string;
  readonly acts_for_owner: boolean;
}

const pairedDevice = object<PairedDevice>({
  device_id: str,
  name: str,
  paired_at: str,
  acts_for_owner: bool,
});

export interface DevicePaired {
  readonly invitation: DeviceInvitation | null;
  readonly device: PairedDevice | null;
  readonly device_token: string | null;
}

const devicePaired = object<DevicePaired>({
  invitation: nullable(deviceInvitation),
  device: nullable(pairedDevice),
  device_token: nullable(str),
});

export interface DeviceDrop {
  readonly device_id: string;
}

const deviceDrop = object<DeviceDrop>({
  device_id: contract("Id"),
});

export interface DeviceDropped {
  readonly device_id: string;
  readonly ended_approvals: number;
}

const deviceDropped = object<DeviceDropped>({
  device_id: str,
  ended_approvals: int,
});

export interface DeviceProof {
  readonly device_token: string;
}

const deviceProof = object<DeviceProof>({
  device_token: str,
});

export interface SandboxStop {
  readonly run_id: string;
  /** The command of the run to stop (its `call_id`); absent: the whole run. */
  readonly call_id?: string;
}

const sandboxStop = object<SandboxStop>({
  run_id: contract("Id"),
  call_id: optional(contract("Id")),
});

export interface SandboxStopped {
  readonly run_id: string;
  readonly stopped: number;
}

const sandboxStopped = object<SandboxStopped>({
  run_id: str,
  stopped: int,
});

export interface SandboxRun {
  readonly run_id: string;
  readonly lease_epoch: number;
  readonly request: ActionRequest;
  readonly wall_ms?: number;
  readonly approval_id?: string;
}

const sandboxRun = object<SandboxRun>({
  run_id: contract("Id"),
  lease_epoch: int,
  request: actionRequest,
  wall_ms: optional(int),
  approval_id: optional(contract("Id")),
});

export interface SandboxOutput {
  readonly sha256: string;
  readonly bytes: number;
  readonly is_redacted: boolean;
}

const sandboxOutput = object<SandboxOutput>({
  sha256: str,
  bytes: int,
  is_redacted: bool,
});

export interface SandboxEnd {
  readonly end: "exited" | "signal" | "deadline" | "output_limit" | "stopped";
  readonly code: number | null;
  readonly stdout: SandboxOutput;
  readonly stderr: SandboxOutput;
  readonly left_behind: number;
  /** False when it is sure that nothing of the command has run. `stderr` says why, in words of the kernel and not of the command. */
  readonly has_begun: boolean;
  readonly duration_ms: number;
  readonly effect_id: string | null;
}

const sandboxEnd = object<SandboxEnd>({
  end: oneOf("exited", "signal", "deadline", "output_limit", "stopped"),
  code: nullable(int),
  stdout: sandboxOutput,
  stderr: sandboxOutput,
  left_behind: int,
  has_begun: bool,
  duration_ms: int,
  effect_id: nullable(str),
});

/** A command in a place of the owner (D71). It names the place, and never what the place may do. */
export interface PlaceRun {
  readonly run_id: string;
  readonly lease_epoch: number;
  readonly place: string;
  readonly argv: string[];
  /** Below the folder of the place. */
  readonly folder?: string;
  readonly wall_ms?: number;
  readonly approval_id?: string;
}

const placeRun = object<PlaceRun>({
  run_id: contract("Id"),
  lease_epoch: int,
  place: contract("PlaceName"),
  argv: list(str),
  folder: optional(str),
  wall_ms: optional(int),
  approval_id: optional(contract("Id")),
});

export interface NewPlace {
  readonly place: Place;
  /** The text of a key that the owner has made for this place. Without it the kernel makes one. */
  readonly key?: string;
}

const newPlace = object<NewPlace>({ place: contract("Place"), key: optional(str) });

export interface StoredPlace {
  readonly place: Place;
  /** For the list of allowed keys on the other computer. A container has none. */
  readonly public_key: string | null;
}

const storedPlace = object<StoredPlace>({ place: contract("Place"), public_key: nullable(str) });

export interface StoredPlaces {
  readonly places: StoredPlace[];
}

const storedPlaces = object<StoredPlaces>({ places: list(storedPlace) });

export interface PlaceRef {
  readonly name: string;
}

export interface PlaceRemoved {
  readonly name: string;
}

const placeRef = object<PlaceRef>({ name: contract("PlaceName") });
const placeRemoved = object<PlaceRemoved>({ name: contract("PlaceName") });

/** What a run asks a tool that the harness has grown. `sha256` is the version with which the run works. */
export interface PartQuestion {
  readonly run_id: string;
  readonly lease_epoch: number;
  readonly artifact_id: string;
  readonly sha256: string;
  readonly input: JsonValue;
  /** 10 seconds without it, and at most two minutes. */
  readonly wall_ms?: number;
}

const partQuestion = object<PartQuestion>({
  run_id: contract("Id"),
  lease_epoch: int,
  artifact_id: str,
  sha256: str,
  input: anyJson,
  wall_ms: optional(int),
});

export interface PartRefusal {
  readonly code: string;
  readonly message: string;
}

/** `refusal` is null when there is an answer. A program that crashed or did not end in time has refused too. */
export interface PartAnswer {
  readonly end: SandboxEnd["end"];
  readonly answer: JsonValue;
  readonly refusal: PartRefusal | null;
  readonly duration_ms: number;
}

const partAnswer = object<PartAnswer>({
  end: oneOf("exited", "signal", "deadline", "output_limit", "stopped"),
  answer: anyJson,
  refusal: nullable(object<PartRefusal>({ code: str, message: str })),
  duration_ms: int,
});

/** The longest time of a part, and then some to lay it out and to end it. */
const PART_MS = 180_000;

export interface SecretCommand {
  readonly name: string;
  /** A program with its whole path, and its words. No shell reads them. */
  readonly command: readonly string[];
}

const secretCommand = object<SecretCommand>({
  name: str,
  command: list(str),
});

export interface SecretDrop {
  readonly name: string;
}

const secretDrop = object<SecretDrop>({
  name: str,
});

export interface SecretDropped {
  readonly name: string;
  readonly deleted: boolean;
}

const secretDropped = object<SecretDropped>({
  name: str,
  deleted: bool,
});

export interface SecretValue {
  readonly name: string;
  readonly value: string;
}

const secretValue = object<SecretValue>({
  name: str,
  value: str,
});

export interface SecretState {
  readonly name: string;
  readonly is_set: boolean;
  /** A program of the owner prints it. Absent for a key that is stored. */
  readonly from_command?: boolean;
}

const secretState = object<SecretState>({
  name: str,
  is_set: bool,
  from_command: optional(bool),
});

export interface SecretRef {
  readonly name: string;
}

const secretRef = object<SecretRef>({
  name: str,
});

/** A webhook as it came, for the kernel to say whether it is signed. The secret stays there. */
export interface SignedWebhook {
  /** The name of the secret, never its value. */
  readonly name: string;
  readonly id: string;
  /** Seconds since 1970, in the digits of the sender. */
  readonly timestamp: string;
  readonly body_base64: string;
  readonly signatures: string;
}

const signedWebhook = object<SignedWebhook>({
  name: str,
  id: str,
  timestamp: str,
  body_base64: str,
  signatures: str,
});

export interface WebhookAnswer {
  readonly is_valid: boolean;
}

const webhookAnswer = object<WebhookAnswer>({
  is_valid: bool,
});

/** A text on its way out. The answer has `***` where a stored secret of the owner was. */
export interface PlainText {
  readonly text: string;
}

const plainText = object<PlainText>({ text: str });

/** A piece of a text that is shown while it is written. `is_awaited`: nobody waits for the next piece, so what is held goes out now. */
export interface TextPiece {
  readonly text: string;
  readonly is_awaited: boolean;
}

/** Everything that one answer or one part of a stream shows. The pieces are one text, in their order. */
export interface ManyTexts {
  readonly texts: readonly string[];
  readonly pieces: readonly TextPiece[];
}

const manyTexts = object<ManyTexts>({
  texts: list(str),
  pieces: list(object<TextPiece>({ text: str, is_awaited: bool })),
});

/** `is_holding`: the end of the piece could begin a secret, so it is not in the text yet. */
export interface TextPieceShown {
  readonly text: string;
  readonly is_holding: boolean;
}

/** `changed` has only the texts that had a secret, with their places. The text after the first `settled` pieces does not depend on them. */
export interface ManyTextsShown {
  readonly changed: readonly { readonly at: number; readonly text: string }[];
  readonly pieces: readonly TextPieceShown[];
  readonly settled: number;
}

const manyTextsShown = object<ManyTextsShown>({
  changed: list(object<ManyTextsShown["changed"][number]>({ at: int, text: str })),
  pieces: list(object<TextPieceShown>({ text: str, is_holding: bool })),
  settled: int,
});

export interface PairedDevices {
  readonly devices: PairedDevice[];
}

const pairedDevices = object<PairedDevices>({
  devices: list(pairedDevice),
});

export interface TrustMethods {
  "trust.approval_create": { params: ApprovalAsk; result: ApprovalQuestion };
  "trust.approval_list": { params: NoParams; result: OpenQuestions };
  "trust.approval_resolve": { params: ApprovalDecision; result: ApprovalAnswer };
  "trust.approval_use": { params: ApprovalUse; result: ApprovalUsed };
  "trust.check_permission": { params: PermissionAsk; result: PermissionAnswer };
  "trust.check_ring0_path": { params: PathRef; result: Ring0Answer };
  "trust.device_list": { params: NoParams; result: PairedDevices };
  "trust.device_pair": { params: DevicePairing; result: DevicePaired };
  "trust.device_revoke": { params: DeviceDrop; result: DeviceDropped };
  "trust.device_verify": { params: DeviceProof; result: PairedDevice };
  "trust.kill_sandbox": { params: SandboxStop; result: SandboxStopped };
  "trust.place_add": { params: NewPlace; result: StoredPlace };
  "trust.place_list": { params: NoParams; result: StoredPlaces };
  "trust.place_remove": { params: PlaceRef; result: PlaceRemoved };
  "trust.review_allow": { params: ReviewYes; result: GivenAnswer };
  /** The program of a part in use answers one question of this run. It changes nothing. */
  "trust.run_part": { params: PartQuestion; result: PartAnswer };
  /** A command in a container or on another computer. A person says yes to every single one. */
  "trust.run_place": { params: PlaceRun; result: SandboxEnd };
  "trust.run_sandboxed": { params: SandboxRun; result: SandboxEnd };
  "trust.secret_command": { params: SecretCommand; result: SecretState };
  "trust.secret_delete": { params: SecretDrop; result: SecretDropped };
  "trust.secret_set": { params: SecretValue; result: SecretState };
  "trust.secret_status": { params: SecretRef; result: SecretState };
  "trust.webhook_verify": { params: SignedWebhook; result: WebhookAnswer };
  "trust.redact": { params: PlainText; result: PlainText };
  "trust.redact_many": { params: ManyTexts; result: ManyTextsShown };
}

export const trustSpecs: Specs<TrustMethods> = {
  "trust.approval_create": {
    principals: SYSTEM,
    writes: true,
    repeat: "command_id",
    types: { params: "ApprovalAsk", result: "ApprovalQuestion" },
    params: approvalAsk,
    result: approvalQuestion,
  },
  "trust.approval_list": {
    principals: OWNER_SYSTEM,
    writes: false,
    repeat: "none",
    types: { params: null, result: "OpenQuestions" },
    params: object<NoParams>({}),
    result: openQuestions,
  },
  "trust.approval_resolve": {
    principals: PERSON,
    writes: true,
    repeat: "command_id",
    types: { params: "ApprovalDecision", result: "ApprovalAnswer" },
    params: contract("ApprovalDecision"),
    result: approvalAnswer,
  },
  "trust.approval_use": {
    principals: SYSTEM,
    writes: true,
    repeat: "command_id",
    types: { params: "ApprovalUse", result: "ApprovalUsed" },
    params: approvalUse,
    result: approvalUsed,
  },
  "trust.check_permission": {
    principals: OWNER_SYSTEM,
    writes: false,
    repeat: "none",
    types: { params: "PermissionAsk", result: "PermissionAnswer" },
    params: permissionAsk,
    result: permissionAnswer,
  },
  "trust.check_ring0_path": {
    principals: OWNER_SYSTEM,
    writes: false,
    repeat: "none",
    types: { params: "PathRef", result: "Ring0Answer" },
    params: pathRef,
    result: ring0Answer,
  },
  "trust.device_list": {
    principals: OWNER_SYSTEM,
    writes: false,
    repeat: "none",
    types: { params: null, result: "PairedDevices" },
    params: object<NoParams>({}),
    result: pairedDevices,
  },
  "trust.device_pair": {
    principals: OWNER_SYSTEM,
    writes: true,
    repeat: "not_safe",
    types: { params: "DevicePairing", result: "DevicePaired" },
    params: devicePairing,
    result: devicePaired,
  },
  "trust.device_revoke": {
    principals: OWNER_SYSTEM,
    writes: true,
    repeat: "command_id",
    types: { params: "DeviceDrop", result: "DeviceDropped" },
    params: deviceDrop,
    result: deviceDropped,
  },
  "trust.device_verify": {
    principals: OWNER_SYSTEM,
    writes: false,
    repeat: "none",
    types: { params: "DeviceProof", result: "PairedDevice" },
    params: deviceProof,
    result: pairedDevice,
  },
  "trust.kill_sandbox": {
    principals: OWNER_SYSTEM,
    writes: true,
    repeat: "command_id",
    types: { params: "SandboxStop", result: "SandboxStopped" },
    params: sandboxStop,
    result: sandboxStopped,
  },
  "trust.review_allow": {
    principals: SYSTEM,
    writes: true,
    repeat: "command_id",
    types: { params: "ReviewYes", result: "GivenAnswer" },
    params: reviewYes,
    result: givenAnswer,
  },
  "trust.run_part": {
    principals: SYSTEM,
    writes: false,
    repeat: "none",
    deadlineMs: PART_MS,
    types: { params: "PartQuestion", result: "PartAnswer" },
    params: partQuestion,
    result: partAnswer,
  },
  "trust.place_add": {
    principals: OWNER,
    writes: true,
    repeat: "not_safe",
    types: { params: "NewPlace", result: "StoredPlace" },
    params: newPlace,
    result: storedPlace,
  },
  "trust.place_list": {
    principals: OWNER_SYSTEM,
    writes: false,
    repeat: "none",
    types: { params: null, result: "StoredPlaces" },
    params: object<NoParams>({}),
    result: storedPlaces,
  },
  "trust.place_remove": {
    principals: OWNER,
    writes: true,
    repeat: "not_safe",
    types: { params: "PlaceRef", result: "PlaceRemoved" },
    params: placeRef,
    result: placeRemoved,
  },
  "trust.run_place": {
    principals: SYSTEM,
    writes: true,
    repeat: "command_id",
    types: { params: "PlaceRun", result: "SandboxEnd" },
    params: placeRun,
    result: sandboxEnd,
  },
  "trust.run_sandboxed": {
    principals: SYSTEM,
    writes: true,
    repeat: "command_id",
    types: { params: "SandboxRun", result: "SandboxEnd" },
    params: sandboxRun,
    result: sandboxEnd,
  },
  "trust.secret_command": {
    principals: OWNER,
    writes: true,
    repeat: "command_id",
    types: { params: "SecretCommand", result: "SecretState" },
    params: secretCommand,
    result: secretState,
    // The program can wait for a finger on a sensor, and the kernel gives it 30 seconds.
    deadlineMs: 45_000,
  },
  "trust.secret_delete": {
    principals: OWNER_SYSTEM,
    writes: true,
    repeat: "command_id",
    types: { params: "SecretDrop", result: "SecretDropped" },
    params: secretDrop,
    result: secretDropped,
  },
  "trust.secret_set": {
    principals: OWNER,
    writes: true,
    repeat: "not_safe",
    types: { params: "SecretValue", result: "SecretState" },
    params: secretValue,
    result: secretState,
  },
  "trust.secret_status": {
    principals: OWNER_SYSTEM,
    writes: false,
    repeat: "none",
    types: { params: "SecretRef", result: "SecretState" },
    params: secretRef,
    result: secretState,
  },
  "trust.webhook_verify": {
    principals: SYSTEM,
    writes: false,
    repeat: "none",
    types: { params: "SignedWebhook", result: "WebhookAnswer" },
    params: signedWebhook,
    result: webhookAnswer,
  },
  "trust.redact": {
    principals: SYSTEM,
    writes: false,
    repeat: "none",
    types: { params: "PlainText", result: "PlainText" },
    params: plainText,
    result: plainText,
  },
  "trust.redact_many": {
    principals: SYSTEM,
    writes: false,
    repeat: "none",
    types: { params: "ManyTexts", result: "ManyTextsShown" },
    params: manyTexts,
    result: manyTextsShown,
  },
};
