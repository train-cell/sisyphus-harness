/**
 * The tools with everything that a run has for code (plan §7.5), over the real kernel: its code program reads the project, and it starts the
 * language server in its sandbox. Only that server is no real one, because no real one can be told to be silent or to lie.
 */
import { execFileSync } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  realpathSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { JsonValue } from "@harness/protocol";
import { type Clock, systemClock } from "@harness/runtime";
import {
  type CodeAccess,
  KernelCode,
  type Line,
  type PatchProposal,
} from "../../src/code-intel/access.ts";
import { editFormat, type FormatName } from "../../src/code-intel/formats.ts";
import { Frames, member } from "../../src/code-intel/rpc.ts";
import { LanguageServers } from "../../src/code-intel/servers.ts";
import { CODE_SOURCE, codeTools } from "../../src/code-intel/tools.ts";
import { DiagnosticsWatch } from "../../src/code-intel/watch.ts";
import { shortDigest } from "../../src/files/edit-format.ts";
import type { Change, EditWatch } from "../../src/files/edit-watch.ts";
import { sha256Of } from "../../src/files/text-file.ts";
import { ALL_OFF } from "../../src/settings.ts";
import type { Behavior } from "../stand-ins/language-server.ts";
import { onClose } from "./kernel-world.ts";
import { read, type World, type WorldOptions, world } from "./world.ts";

const PROGRAM = fileURLToPath(new URL("../stand-ins/language-server.ts", import.meta.url));

export interface Heard {
  /** Which server: the first one is 1. */
  readonly start: number;
  readonly method: string;
  readonly params: JsonValue | undefined;
}

/**
 * watches: the real way to the code of the kernel, for somebody who listens. Everything goes to the kernel, and everything comes from it. A test reads
 * what was asked and what a server was told, and can let something happen outside at that moment.
 */
export class WatchedCode implements CodeAccess {
  readonly asked: object[] = [];
  readonly edits: JsonValue[][] = [];
  /** What the servers were told. */
  readonly heard: Heard[] = [];
  /** What our side has answered to questions of a server. */
  readonly answered: JsonValue[] = [];
  starts = 0;
  /** Right before a question about a file goes to the kernel, and right before a server starts. */
  before: (what: "read" | "propose" | "start") => void | Promise<void> = () => undefined;
  /** What becomes of a piece on its way from the kernel to the tool. */
  damages: (piece: PatchProposal) => PatchProposal = (piece) => piece;
  /** When a server is told something. */
  onTold: (heard: Heard) => void = () => undefined;
  readonly #code: KernelCode;
  readonly #tellServer: (start: number) => void;

  constructor(code: KernelCode, tellServer: (start: number) => void) {
    this.#code = code;
    this.#tellServer = tellServer;
  }

  async read(path: string, from: number, count: number, signal: AbortSignal) {
    await this.before("read");
    return this.#code.read(path, from, count, signal);
  }

  async propose(path: string, base: string, edits: readonly JsonValue[], signal: AbortSignal) {
    this.edits.push([...edits]);
    await this.before("propose");
    return this.damages(await this.#code.propose(path, base, edits, signal));
  }

  impact(about: Parameters<CodeAccess["impact"]>[0], hops: number, signal: AbortSignal) {
    this.asked.push({ ...about, hops });
    return this.#code.impact(about, hops, signal);
  }

  search(text: string, limit: number, signal: AbortSignal) {
    this.asked.push({ text, limit });
    return this.#code.search(text, limit, signal);
  }

  changes(since: string | null, signal: AbortSignal) {
    return this.#code.changes(since, signal);
  }

  async openServer(language: string): Promise<Line> {
    this.starts += 1;
    const start = this.starts;
    this.#tellServer(start);
    await this.before("start");
    const line = await this.#code.openServer(language);
    const frames = new Frames();
    // watches: what is told to the real server, which gets every byte.
    return {
      send: (bytes) => {
        for (const message of frames.add(bytes)) {
          const [method, params] = [member(message, "method"), member(message, "params")];
          if (typeof method !== "string") this.answered.push(message);
          else {
            const heard = { start, method, params };
            this.heard.push(heard);
            this.onTold(heard);
          }
        }
        return line.send(bytes);
      },
      receive: () => line.receive(),
      close: () => line.close(),
    };
  }

  close(): void {
    this.#code.close();
  }
}

export interface CodeWorldOptions
  extends Omit<WorldOptions, "code" | "editFormat" | "watch" | "fill"> {
  readonly behavior?: Behavior;
  readonly format?: FormatName;
  /** What the owner has written about servers. Usually this one, for Python, in a project that is trusted. */
  readonly servers?: "none" | "untrusted";
  readonly patienceMs?: number;
  readonly clock?: Clock;
}

export interface CodeWorld extends World {
  readonly intel: WatchedCode;
  readonly servers: LanguageServers;
  readonly watch: EditWatch;
  /** The changes that the look after an edit was told. */
  readonly seen: (readonly Change[])[];
  /** The server is like this from its next message on. */
  behaves(behavior: Behavior): void;
  /** How many programs of the server still run on this computer. */
  running(): number;
  /** The owner changes `config/code.json`. */
  owns(servers: CodeWorldOptions["servers"] | "one"): void;
  /** An edit through the tool, and what its answer says after the lines around the change. Null: nothing. */
  edit(path: string, after: string, signal?: AbortSignal): Promise<string | null>;
}

export async function codeWorld(options: CodeWorldOptions = {}): Promise<CodeWorld> {
  const { behavior = {}, format, servers: wish, patienceMs = 60_000, clock, ...rest } = options;
  const made: Pick<CodeWorld, "intel" | "servers" | "watch" | "behaves" | "owns" | "running">[] =
    [];
  const seen: (readonly Change[])[] = [];
  const at = await world({
    settings: ALL_OFF,
    ...rest,
    fill: async ({ home, registry, kernel, contract, grant }) => {
      const { root } = contract.project;
      // The sandbox lets a server read the folders of its program, and nothing of the home of the harness.
      const own = join(home, "..", "server");
      mkdirSync(own);
      const folder = realpathSync(own);
      const file = join(folder, "behavior.json");
      // Node looks for the kind of a module beside it and in every folder above, which the sandbox does not let it read.
      const program = join(folder, "language-server.ts");
      copyFileSync(PROGRAM, program);
      writeFileSync(join(folder, "package.json"), JSON.stringify({ type: "module" }));
      let now = behavior;
      let start = 0;
      // The server that has just started reads the file while the next number is written, and must never find half of it.
      const write = () => {
        writeFileSync(`${file}.next`, JSON.stringify({ ...now, start }));
        renameSync(`${file}.next`, file);
      };
      const owns: CodeWorld["owns"] = (which) => {
        const argv = [process.execPath, "--no-warnings", program, file];
        const tools = [dirname(dirname(process.execPath)), folder];
        const settings = {
          trusted: which === "untrusted" ? [] : [root],
          servers: which === "none" ? [] : [{ language: "python", argv, tools }],
        };
        const place = join(home, "config", "code.json");
        writeFileSync(place, JSON.stringify(settings), { mode: 0o600 });
      };
      owns(wish ?? "one");
      write();
      const intel = new WatchedCode(
        await KernelCode.connect({ appHome: home, run: grant.run }),
        (count) => {
          start = count;
          write();
        },
      );
      const time = clock ?? systemClock;
      const servers = new LanguageServers(intel, root, time);
      onClose(async () => {
        await servers.close();
        intel.close();
      });
      const real = new DiagnosticsWatch({
        ...{ contract, kernel, code: intel, servers, patienceMs, clock: time },
      });
      // watches: which changes the real watch is told about.
      const watch: EditWatch = {
        after: (changes, signal) => {
          seen.push(changes);
          return real.after(changes, signal);
        },
      };
      registry.replace(CODE_SOURCE, codeTools({ kernel, code: intel, servers, watch }));
      const behaves = (next: Behavior) => {
        now = next;
        write();
      };
      const running = () => {
        const all = execFileSync("/bin/ps", ["-axo", "command="], { maxBuffer: 64 << 20 });
        return `${all}`.split("\n").filter((line) => line.includes(` ${program} ${file}`)).length;
      };
      made.push({ intel, servers, watch, behaves, owns, running });
      return { watch, ...(format === undefined ? {} : { editFormat: editFormat(format, intel) }) };
    },
  });
  const [mine] = made;
  if (mine === undefined) throw new Error("the registry was not filled");
  const edit: CodeWorld["edit"] = async (path, after, signal) => {
    const isThere = existsSync(join(at.root, path));
    const digest = isThere ? shortDigest(sha256Of(read(at.root, path))) : undefined;
    const values = { path, text: after, ...(digest === undefined ? {} : { digest }) };
    const done = await at.call("write", values, signal);
    if (!done.ok) throw new Error(`${done.code}: ${done.text}`);
    // The first line says that it is written.
    const rest = done.text.split("\n").slice(1).join("\n");
    return rest === "" ? null : rest;
  };
  return { ...at, ...mine, seen, edit };
}
