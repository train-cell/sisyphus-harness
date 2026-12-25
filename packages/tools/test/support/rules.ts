/** The rule file of the owner (`config/rules.toml`), as a person would write it. The kernel reads it again when it has changed. */
import { mkdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export type Says = "allow" | "ask" | "deny";

const REASONS: Readonly<Record<Says, string>> = {
  allow: "allowed in this test",
  ask: "somebody decides",
  deny: "not here",
};

export interface More {
  readonly reason?: string;
  /** Only a person can answer, and no review. */
  readonly isForPerson?: boolean;
}

export class OwnerRules {
  readonly #file: string;
  #rules: string[] = [];

  constructor(appHome: string) {
    mkdirSync(join(appHome, "config"), { recursive: true, mode: 0o700 });
    this.#file = join(appHome, "config", "rules.toml");
  }

  /** About a command that begins with these words. */
  command(says: Says, words: readonly string[], more: More = {}): this {
    return this.#add("command", says, more, [
      `prefix = [${words.map(text).join(", ")}]`,
      `match = [${text(words.map(quoted).join(" "))}]`,
      `not_match = ["something-else"]`,
    ]);
  }

  /** About a place of the project, or about all of them. */
  path(says: Says, place: string, more: More & { access?: "read" | "write" } = {}): this {
    return this.#add("path", says, more, [
      `globs = [${text(place)}]`,
      ...(more.access === undefined ? [] : [`access = [${text(more.access)}]`]),
      `unless = ["never/**"]`,
      `match = [${text(place.replaceAll("*", "x"))}]`,
      `not_match = ["never/x"]`,
    ]);
  }

  /** There is no rule of the owner any more. */
  clear(): void {
    this.#rules = [];
    rmSync(this.#file, { force: true });
  }

  #add(kind: "command" | "path", says: Says, more: More, lines: readonly string[]): this {
    const count = this.#rules.length;
    const rule = [
      `[[${kind}]]`,
      `id = "test-${says}${count === 0 ? "" : `-${count}`}"`,
      `decision = "${says}"`,
      `reason = ${text(more.reason ?? REASONS[says])}`,
      ...(more.isForPerson === true ? ["ring_2b = true"] : []),
      ...lines,
    ];
    this.#rules.push(rule.join("\n"));
    const head = 'version = 1\npolicy_version = "1.0.0"';
    // The kernel may read at any moment, and half a file would refuse everything.
    const part = `${this.#file}.new`;
    writeFileSync(part, `${[head, ...this.#rules].join("\n\n")}\n`, { mode: 0o600 });
    renameSync(part, this.#file);
    return this;
  }
}

const text = (value: string) => JSON.stringify(value);
const quoted = (word: string) => (/^[\w./-]+$/.test(word) ? word : `'${word}'`);
