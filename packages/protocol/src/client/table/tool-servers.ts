/**
 * The `mcp.*` methods: the owner signs in at a server of tools, and a run speaks with it through the kernel, which has the token
 * (methods/tool_servers.rs, decision 0002 "A server of tools with a sign-in"). A token goes in with `mcp.sign_in` and no method gives one out.
 * A server can want a key instead: then the owner has named a stored one in `config/mcp.json`, and the kernel adds it in the same way.
 */
import { bool, contract, int, list, nullable, object, optional, str } from "../checks.ts";
import {
  type ProviderAsked,
  type ProviderFailed,
  type ProviderHeader,
  type ProviderRead,
  providerAsked,
  providerFailed,
  providerHeader,
  providerRead,
} from "./provider.ts";
import { type NoParams, OWNER, OWNER_SYSTEM, type Specs, SYSTEM, WORKER } from "./shape.ts";
import { type ActionRequest, actionRequest } from "./trust.ts";

/** What the owner's program has got at the end of a sign-in. */
export interface NewSignIn {
  /** The name of the server in the settings, and its whole address. */
  readonly server: string;
  readonly resource: string;
  readonly issuer: string;
  /** Where the tokens are renewed. */
  readonly token_endpoint: string;
  readonly client_id: string;
  readonly client_secret?: string;
  /** Whether the secret of the client goes in a header and not in the body. */
  readonly secret_in_header?: boolean;
  readonly access_token: string;
  readonly refresh_token?: string;
  /** Seconds from now. */
  readonly expires_in?: number;
  readonly scope?: string;
  /** The name of the server for a renewal, when it is not its address. */
  readonly audience?: string;
}

const newSignIn = object<NewSignIn>({
  server: str,
  resource: str,
  issuer: str,
  token_endpoint: str,
  client_id: str,
  client_secret: optional(str),
  secret_in_header: optional(bool),
  access_token: str,
  refresh_token: optional(str),
  expires_in: optional(int),
  scope: optional(str),
  audience: optional(str),
});

export interface SignedIn {
  readonly server: string;
  readonly resource: string;
  readonly issuer: string;
  readonly scope: string | null;
}

const signedIn = object<SignedIn>({
  server: str,
  resource: str,
  issuer: str,
  scope: nullable(str),
});

export interface SignIns {
  readonly servers: SignedIn[];
}

const signIns = object<SignIns>({ servers: list(signedIn) });

export interface SignOut {
  readonly server: string;
  readonly resource: string;
}

const signOut = object<SignOut>({ server: str, resource: str });

export interface SignedOut {
  readonly server: string;
  readonly was_signed_in: boolean;
}

const signedOut = object<SignedOut>({ server: str, was_signed_in: bool });

/** The name of a stored key and its header, as they stand in the file of the owner. Without a header: `Authorization: Bearer`. */
export interface NamedKey {
  readonly name: string;
  readonly header?: string;
}

const namedKey = object<NamedKey>({ name: str, header: optional(str) });

export interface ServerMessage {
  readonly run_id: string;
  readonly server: string;
  readonly resource: string;
  /** `GET`, `POST` or `DELETE`. */
  readonly way: string;
  /** Only `accept`, `last-event-id`, `mcp-protocol-version` and `mcp-session-id`. The kernel writes every other one itself. */
  readonly headers?: readonly ProviderHeader[];
  /** JSON for `POST`, and else nothing. */
  readonly body?: string;
  /** The key about which the person was asked. The kernel sends nothing when their file says anything else. Without it: the sign-in. */
  readonly key?: NamedKey;
}

const serverMessage = object<ServerMessage>({
  run_id: contract("Id"),
  server: str,
  resource: str,
  way: str,
  headers: optional(list(providerHeader)),
  body: optional(str),
  key: optional(namedKey),
});

/** The program of a server that gets stored keys of the owner in its environment (`keys` in `config/mcp.json`). */
export interface ProgramStart {
  readonly run_id: string;
  readonly lease_epoch: number;
  /** A command of the class `mcp`, with the name of the server as its `target`. It is the one of the file, or nothing starts. */
  readonly request: ActionRequest;
  /** The yes of a person to exactly this. It is used here, and the next start needs another one. */
  readonly approval_id?: string;
}

const programStart = object<ProgramStart>({
  run_id: contract("Id"),
  lease_epoch: int,
  request: actionRequest,
  approval_id: optional(contract("Id")),
});

export interface ProgramStarted {
  /** For `codeidx.talk_server`, which carries the bytes of every program that the kernel holds for a run. */
  readonly server_id: string;
}

const programStarted = object<ProgramStarted>({ server_id: str });

export interface ServerPiece {
  /** Null while there is no answer. */
  readonly status: number | null;
  readonly headers: ProviderHeader[];
  readonly data_base64: string;
  /** Nothing more will come. */
  readonly has_ended: boolean;
  /** Why there is no whole answer. */
  readonly failed: ProviderFailed | null;
}

const serverPiece = object<ServerPiece>({
  status: nullable(int),
  headers: list(providerHeader),
  data_base64: str,
  has_ended: bool,
  failed: nullable(providerFailed),
});

export interface ToolServerMethods {
  "mcp.sign_in": { params: NewSignIn; result: SignedIn };
  "mcp.sign_out": { params: SignOut; result: SignedOut };
  "mcp.sign_ins": { params: NoParams; result: SignIns };
  "mcp.open_request": { params: ServerMessage; result: ProviderAsked };
  "mcp.open_program": { params: ProgramStart; result: ProgramStarted };
  "mcp.read_answer": { params: ProviderRead; result: ServerPiece };
}

export const toolServerSpecs: Specs<ToolServerMethods> = {
  "mcp.sign_in": {
    principals: OWNER,
    writes: true,
    repeat: "not_safe",
    types: { params: "NewSignIn", result: "SignedIn" },
    params: newSignIn,
    result: signedIn,
  },
  "mcp.sign_out": {
    principals: OWNER,
    writes: true,
    repeat: "command_id",
    types: { params: "SignOut", result: "SignedOut" },
    params: signOut,
    result: signedOut,
  },
  "mcp.sign_ins": {
    principals: OWNER_SYSTEM,
    writes: false,
    repeat: "none",
    types: { params: null, result: "SignIns" },
    params: object<NoParams>({}),
    result: signIns,
  },
  "mcp.open_request": {
    principals: WORKER,
    writes: true,
    repeat: "not_safe",
    types: { params: "ServerMessage", result: "ProviderAsked" },
    params: serverMessage,
    result: providerAsked,
  },
  "mcp.open_program": {
    principals: SYSTEM,
    writes: true,
    repeat: "not_safe",
    types: { params: "ProgramStart", result: "ProgramStarted" },
    params: programStart,
    result: programStarted,
  },
  "mcp.read_answer": {
    principals: WORKER,
    writes: true,
    repeat: "not_safe",
    types: { params: "ProviderRead", result: "ServerPiece" },
    params: providerRead,
    result: serverPiece,
  },
};
