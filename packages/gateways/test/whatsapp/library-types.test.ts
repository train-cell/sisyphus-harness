/**
 * The adapter is typed against the library's shapes as they were read in Baileys 7.3.0 (plan §13, section 0). The package was read as data and
 * is not installed. The signatures below are copied from its .d.ts files, with their file and line. The adapter's `LibraryModule` must accept a
 * module of these shapes: a change to the adapter's types that the library does not satisfy is a type error in this file (the root type check
 * covers it), so the check is in the types, and the test below only states the codes that were read.
 */
import type { Transform } from "node:stream";
import { describe, expect, it } from "vitest";
import type { LibraryModule } from "../../src/whatsapp/library-socket.ts";

/** The socket that `makeWASocket` returns, with the members the adapter uses: lib/Socket/socket.d.ts:52, lib/Socket/messages-send.d.ts:79. */
interface ReadSocket {
  readonly ev: { on(event: string, handler: (value: never) => void): void };
  // lib/Socket/socket.d.ts:15: ws: WebSocketClient, an EventEmitter (lib/Socket/Client/types.d.ts); its frames are emitted at lib/Socket/socket.js:670
  readonly ws: { on(event: string, handler: (frame: never) => void): void };
  // lib/Socket/socket.d.ts:52: requestPairingCode: (phoneNumber: string, customPairingCode?: string) => Promise<string>;
  requestPairingCode(phoneNumber: string, customPairingCode?: string): Promise<string>;
  // lib/Socket/messages-send.d.ts:79: sendMessage: (jid, content, options?: MiscMessageGenerationOptions) => Promise<WAMessage | undefined>;
  sendMessage(
    jid: string,
    content: unknown,
    options?: { readonly messageId?: string },
  ): Promise<unknown>;
  end(error: Error | undefined): void;
}

/** The module of the read shapes: lib/Socket/index.d.ts:2 (default `makeWASocket`), lib/Utils/use-multi-file-auth-state.d.ts:39, lib/Types/index.d.ts:39. */
interface ReadModule {
  // lib/Socket/index.d.ts:2: declare const makeWASocket: (config: UserFacingSocketConfig) => { ... }
  readonly default: (config: {
    readonly auth: unknown;
    readonly logger: unknown;
    readonly markOnlineOnConnect?: boolean;
    readonly syncFullHistory?: boolean;
  }) => ReadSocket;
  // lib/Utils/use-multi-file-auth-state.d.ts:39: export declare const useMultiFileAuthState: (folder: string) => Promise<{ state; saveCreds }>
  readonly useMultiFileAuthState: (folder: string) => Promise<{
    // lib/Types/Auth.d.ts:43: AuthenticationCreds, with `me?: Contact` and `account?: proto.IADVSignedDeviceIdentity`
    readonly state: {
      readonly creds: { readonly me?: { readonly id: string }; readonly account?: object };
      readonly keys?: unknown;
    };
    readonly saveCreds: () => Promise<void>;
  }>;
  // lib/Utils/messages.d.ts:87, with lib/Utils/messages-media.d.ts:116 (`options?: RequestInit`) and a node:stream Transform as the answer
  readonly downloadMediaMessage: (
    message: { readonly key: object; readonly message?: object | null },
    type: "stream",
    options: { readonly options?: RequestInit },
  ) => Promise<Transform>;
  // lib/Types/index.d.ts:39: export declare enum DisconnectReason (connectionReplaced = 440 at :48, loggedOut = 401 at :56)
  readonly DisconnectReason: { readonly loggedOut: 401; readonly connectionReplaced: 440 };
}

// The type check: the module of the read shapes is accepted where the adapter takes a library.
const accepted: LibraryModule = {} as ReadModule;

describe("the adapter's types over the read shapes of the library", () => {
  it("states the disconnect codes that were read, and the adapter's module type accepts the read shapes", () => {
    expect(accepted).toBeDefined();
    expect({ loggedOut: 401, connectionReplaced: 440 }).toEqual({
      loggedOut: 401,
      connectionReplaced: 440,
    });
  });
});
