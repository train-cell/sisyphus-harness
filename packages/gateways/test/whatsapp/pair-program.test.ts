/**
 * The pairing of the owner's phone (plan §13, H14 P4): the pairing program over a stand-in library with the library's names. No phone is
 * paired, and nothing connects; the test gives the code, and the phone's taking of it, by its own calls.
 */
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { GatewayError } from "../../src/core/errors.ts";
import type { LibraryModule } from "../../src/whatsapp/library-socket.ts";
import { type PairingOutcome, pairSession } from "../../src/whatsapp/pair-program.ts";
import { pairingNextOf } from "../../src/whatsapp/setup.ts";
import { pairedCredentials } from "../support/standin-library.ts";

type Handler = (value: unknown) => void;

/**
 * One socket: the code it gives, and the events that the test emits.
 * stands in: the WhatsApp library, which is not installed here and which only the owner may connect.
 */
class FakeSocket {
  readonly handlers = new Map<string, Handler[]>();
  readonly ev: { on(event: string, handler: Handler): void };
  ended = false;
  readonly config: { readonly auth: { creds: object }; readonly logger: unknown };
  readonly answer: (phone: string) => Promise<string>;
  constructor(
    config: { readonly auth: { creds: object }; readonly logger: unknown },
    answer: (phone: string) => Promise<string>,
  ) {
    this.config = config;
    this.answer = answer;
    this.ev = {
      on: (event, handler) => {
        this.handlers.set(event, [...(this.handlers.get(event) ?? []), handler]);
      },
    };
  }
  emit(event: string, value: unknown): void {
    for (const handler of this.handlers.get(event) ?? []) handler(value);
  }
  requestPairingCode(phone: string): Promise<string> {
    return this.answer(phone);
  }
  end(): void {
    this.ended = true;
  }
}

/**
 * The module: a new device has no account, and the phone's taking of the code gives it one.
 * stands in: the WhatsApp library, which is not installed here and which only the owner may connect.
 */
function standIn(answer: (phone: string) => Promise<string> = async () => "ABCD-1234") {
  const made: FakeSocket[] = [];
  // stands in: the WhatsApp library, with the names that the channel uses of it.
  const library = {
    DisconnectReason: { loggedOut: 401, connectionReplaced: 440 },
    useMultiFileAuthState: async (folder: string) => {
      const file = join(folder, "creds.json");
      const creds = existsSync(file)
        ? (JSON.parse(readFileSync(file, "utf8")) as object)
        : { registered: false };
      return {
        state: { creds },
        saveCreds: async () => {
          writeFileSync(join(folder, "creds.json"), JSON.stringify(creds));
        },
      };
    },
    default: (config: { auth: { creds: object }; logger: unknown }) => {
      const socket = new FakeSocket(config, answer);
      made.push(socket);
      return socket;
    },
  };
  return { library: library as unknown as LibraryModule, made };
}

let home: string;
let folder: string;
let lines: string[];

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "wa-pair-"));
  folder = join(home, "gateways", "whatsapp", "session");
  lines = [];
});
afterEach(() => {
  rmSync(home, { recursive: true, force: true });
});

const out = (line: string): void => {
  lines.push(line);
};

/** Waits until the stand-in has made its socket, so that the test can take the code. */
async function untilMade(made: FakeSocket[]): Promise<FakeSocket> {
  for (let i = 0; i < 200; i += 1) {
    const socket = made[0];
    if (socket !== undefined) return socket;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw new Error("the stand-in made no socket");
}

describe("the pairing of the phone, over a stand-in library", () => {
  it("the code is shown, and once the phone takes it the session is kept with the rights of the owner: paired", async () => {
    const { library, made } = standIn();
    const pairing = pairSession(library, { folder, phone: "15555550101", out, timeoutMs: 5_000 });
    const socket = await untilMade(made);
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(
      lines.some((line) => line.includes("ABCD-1234") && line.includes("Enter this code")),
    ).toBe(true);
    expect(lines.some((line) => line.includes("ABCD-1234") && line.includes("Γράψε αυτόν"))).toBe(
      true,
    );
    // The phone has taken the code. First only the number is known, then the account comes, and then the server closes the connection.
    Object.assign(socket.config.auth.creds, { registered: true });
    socket.emit("creds.update", {});
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(socket.ended).toBe(false);
    Object.assign(socket.config.auth.creds, pairedCredentials("15555550101"));
    socket.emit("creds.update", {});
    socket.emit("connection.update", { isNewLogin: true });
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(socket.ended).toBe(false);
    socket.emit("connection.update", { connection: "close" });
    expect(await pairing).toBe<PairingOutcome>("paired");
    expect(statSync(join(folder, "creds.json")).mode & 0o777).toBe(0o600);
    expect(statSync(folder).mode & 0o777).toBe(0o700);
    expect(socket.ended).toBe(true);
  });

  it("a time over leaves no half session", async () => {
    const { library } = standIn();
    const outcome = await pairSession(library, {
      folder,
      phone: "15555550101",
      out,
      timeoutMs: 50,
    });
    expect(outcome).toBe("timeout");
    expect(readdirSync(folder)).toEqual([]);
    expect(lines.some((line) => line.includes("nothing is kept"))).toBe(true);
  });

  it("Ctrl-C leaves no half session", async () => {
    const { library, made } = standIn();
    const controller = new AbortController();
    const pairing = pairSession(library, {
      folder,
      phone: "15555550101",
      out,
      timeoutMs: 5_000,
      signal: controller.signal,
    });
    await untilMade(made);
    controller.abort();
    expect(await pairing).toBe<PairingOutcome>("interrupted");
    expect(readdirSync(folder)).toEqual([]);
  });

  it("a phone that the account refuses is named as refused, and nothing is kept", async () => {
    const { library } = standIn(async () => {
      throw new GatewayError("ERR_REFUSED", "refused");
    });
    const outcome = await pairSession(library, {
      folder,
      phone: "15555550101",
      out,
      timeoutMs: 5_000,
    });
    expect(outcome).toBe("refused");
    expect(readdirSync(folder)).toEqual([]);
    expect(lines.some((line) => line.includes("the account refused it"))).toBe(true);
  });

  it("a session that is there already is never paired again, and the library makes no device", async () => {
    mkdirSync(folder, { recursive: true, mode: 0o700 });
    writeFileSync(join(folder, "creds.json"), JSON.stringify(pairedCredentials("15555550199")));
    const { library, made } = standIn();
    expect(
      await pairSession(library, { folder, phone: "15555550101", out, timeoutMs: 50 }).catch(
        (error: unknown) => (error instanceof GatewayError ? error.code : "other"),
      ),
    ).toBe("ERR_SESSION_EXISTS");
    expect(made).toHaveLength(0);
  });

  it("a session folder outside gateways/whatsapp/session is refused before anything is made", async () => {
    const { library, made } = standIn();
    const code = await pairSession(library, {
      folder: join(home, "elsewhere"),
      phone: "15555550101",
      out,
      timeoutMs: 50,
    }).catch((error: unknown) => (error instanceof GatewayError ? error.code : "other"));
    expect(code).toBe("ERR_SESSION_PLACE");
    expect(made).toHaveLength(0);
  });
});

describe("the setup command: when it may start the pairing", () => {
  const ready = {
    person: true,
    json: false,
    switchOn: true,
    libraryThere: true,
    libraryCommand: "the install command",
    sessionThere: false,
    switchCommand: "app flags set gateway.whatsapp on",
  };

  it("pairs only at a terminal, with the switch on, the library installed and no session", () => {
    expect(pairingNextOf(ready, "both")).toEqual({ kind: "pair" });
  });

  it("with --json, or without a terminal, it says where to pair and starts nothing, in both languages", () => {
    for (const ask of [
      { ...ready, json: true },
      { ...ready, person: false },
    ]) {
      const next = pairingNextOf(ask, "both");
      expect(next.kind).toBe("sentence");
      if (next.kind === "sentence") {
        expect(next.text).toContain("gateway whatsapp setup");
        expect(next.text).toContain("terminal");
        expect(next.text).toMatch(/[α-ω]/u);
      }
    }
  });

  it("with the switch off, the library missing, or a session there already, it names the next step and starts nothing", () => {
    const off = pairingNextOf({ ...ready, switchOn: false }, "both");
    expect(off).toMatchObject({ kind: "sentence" });
    expect(off.kind === "sentence" && off.text).toContain("app flags set gateway.whatsapp on");
    const missing = pairingNextOf({ ...ready, libraryThere: false }, "both");
    expect(missing.kind === "sentence" && missing.text).toContain("not installed");
    const there = pairingNextOf({ ...ready, sessionThere: true }, "both");
    expect(there.kind === "sentence" && there.text).toContain("remove");
  });
});
