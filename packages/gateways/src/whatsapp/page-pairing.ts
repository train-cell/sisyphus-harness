/**
 * The pairing that the owner begins on the page of this computer (plan Appendix C, H14 P4): the same program as at the terminal, in a process of
 * its own with the same clean environment. It gives each code that the phone's camera reads, and the newest one stands here until the pairing
 * ends. One pairing at a time. A stop is the Ctrl-C of the terminal: nothing that counts as paired is left. The end of this process is a stop
 * too, however it comes: the program holds the other end of a pipe and hears it close.
 */
import { type ChildProcess, spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { PAIRING_EXIT, WAIT } from "./pair-program.ts";
import { PAIR_PROGRAM, pairingEnvOf } from "./pairing.ts";

export interface PairingShown {
  readonly state: "waiting" | "paired" | "refused" | "timeout" | "stopped" | "busy" | "failed";
  /** What the camera reads. Null before the first code, and as soon as the pairing has ended. */
  readonly code: string | null;
  readonly until_utc: string;
}

/** So long a program may take to leave after its Ctrl-C. */
const LEAVE_MS = 15_000;

const ENDS: ReadonlyMap<number | null, PairingShown["state"]> = new Map([
  [PAIRING_EXIT.paired, "paired"],
  [PAIRING_EXIT.refused, "refused"],
  [PAIRING_EXIT.timeout, "timeout"],
  [PAIRING_EXIT.interrupted, "stopped"],
  [PAIRING_EXIT.busy, "busy"],
]);

export class PagePairing {
  readonly #appHome: string;
  readonly #env: Readonly<Record<string, string | undefined>>;
  readonly #seconds: number;
  #shown: PairingShown | null = null;
  #child: ChildProcess | null = null;
  #ended: Promise<void> = Promise.resolve();

  constructor(options: {
    readonly appHome: string;
    readonly env: Readonly<Record<string, string | undefined>>;
    readonly seconds?: number;
  }) {
    this.#appHome = options.appHome;
    this.#env = options.env;
    this.#seconds = options.seconds ?? WAIT.default;
  }

  /** The pairing that is under way, or how the last one ended. Null when none was begun here. */
  get shown(): PairingShown | null {
    return this.#shown;
  }

  /** Begins one, or gives the one that is under way. Whether one may begin (the switch, the library, no session yet) asks the caller first. */
  begin(): PairingShown {
    if (this.#child !== null && this.#shown !== null) return this.#shown;
    const until_utc = new Date(Date.now() + this.#seconds * 1_000).toISOString();
    const waiting: PairingShown = { state: "waiting", code: null, until_utc };
    const child = spawn(
      process.execPath,
      [PAIR_PROGRAM, "--page", "--wait", String(this.#seconds)],
      {
        env: pairingEnvOf(this.#env, { APP_HOME: this.#appHome }),
        stdio: ["pipe", "pipe", "ignore"],
      },
    );
    this.#child = child;
    this.#shown = waiting;
    // intentionally ignored: nothing is written there, and the end of the program is heard below
    child.stdin.on("error", () => undefined);
    createInterface({ input: child.stdout }).on("line", (line) => {
      const code = codeIn(line);
      if (code !== null && this.#child === child) this.#shown = { ...waiting, code };
    });
    this.#ended = new Promise((done) => {
      const end = (state: PairingShown["state"]): void => {
        if (this.#child === child) {
          this.#child = null;
          this.#shown = { ...waiting, state };
        }
        done();
      };
      child.once("error", () => end("failed"));
      child.once("close", (code) => end(ENDS.get(code) ?? "failed"));
    });
    return waiting;
  }

  /** Ends the one that is under way, and waits until its program is gone. A phone that has taken the code already stays paired. */
  async stop(): Promise<PairingShown | null> {
    const child = this.#child;
    if (child !== null) {
      child.kill("SIGINT");
      const late = setTimeout(() => child.kill("SIGKILL"), LEAVE_MS);
      await this.#ended;
      clearTimeout(late);
    }
    return this.#shown;
  }
}

function codeIn(line: string): string | null {
  try {
    const { code } = JSON.parse(line) as { code?: unknown };
    return typeof code === "string" ? code : null;
  } catch {
    // intentionally ignored: the library can write a line of its own, and that is no code
    return null;
  }
}
