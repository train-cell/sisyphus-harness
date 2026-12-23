/** Everything that a run has for code (plan §7.5): the way to edit, the look after an edit, and the tools for the shelf. */
import type { TaskContract } from "@harness/runtime";
import type { EditFormat } from "../files/edit-format.ts";
import type { EditWatch } from "../files/edit-watch.ts";
import type { KernelAccess } from "../kernel/access.ts";
import type { Tool } from "../tool.ts";
import { KernelCode, type KernelCodeOptions } from "./access.ts";
import { editFormat, type FormatName } from "./formats.ts";
import { LanguageServers } from "./servers.ts";
import { codeTools } from "./tools.ts";
import { DiagnosticsWatch } from "./watch.ts";

export interface CodeIntelOptions extends KernelCodeOptions {
  readonly kernel: Pick<KernelAccess, "check">;
  /** How long an edit waits for the word of a language server. */
  readonly patienceMs?: number;
}

export class CodeIntel {
  readonly watch: EditWatch;
  /** For the registry, under the source `CODE_SOURCE`. */
  readonly tools: readonly Tool[];
  readonly #code: KernelCode;
  readonly #servers: LanguageServers;

  private constructor(options: CodeIntelOptions, code: KernelCode, contract: TaskContract) {
    const { kernel, patienceMs } = options;
    this.#code = code;
    this.#servers = new LanguageServers(code, contract.project.root);
    const servers = this.#servers;
    const patience = patienceMs === undefined ? {} : { patienceMs };
    this.watch = new DiagnosticsWatch({ contract, kernel, code, servers, ...patience });
    this.tools = codeTools({ kernel, code, servers, watch: this.watch });
  }

  static async connect(options: CodeIntelOptions): Promise<CodeIntel> {
    return new CodeIntel(options, await KernelCode.connect(options), options.run.contract);
  }

  /** The way in which a model edits. Its profile knows what works for it. */
  format(name: FormatName = "anchored"): EditFormat {
    return editFormat(name, this.#code);
  }

  /** For people: the languages without a server in this run, and why. */
  missing(): { readonly language: string; readonly why: string; readonly isBroken: boolean }[] {
    return this.#servers.missing();
  }

  async close(): Promise<void> {
    await this.#servers.close();
    this.#code.close();
  }
}
