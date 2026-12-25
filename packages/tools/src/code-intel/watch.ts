/**
 * After an edit, only the problems that the edit has caused (plan §7.1 step 6). The language server first gets the old text of
 * the files and then the new one, and what it says about both is compared. Files that use the changed ones are looked at too,
 * because a changed function breaks its callers and not itself.
 */
import { join } from "node:path";
import { type Clock, systemClock, type TaskContract } from "@harness/runtime";
import { codeOf, messageOf, ToolError } from "../errors.ts";
import type { Change, EditWatch } from "../files/edit-watch.ts";
import { readTextFile } from "../files/text-file.ts";
import type { KernelAccess } from "../kernel/access.ts";
import { oneLine } from "../text.ts";
import type { CodeAccess } from "./access.ts";
import { languageOf } from "./languages.ts";
import { type LineMap, lineMap } from "./line-map.ts";
import { described, newProblems, type Problem } from "./problems.ts";
import type { LanguageServers } from "./servers.ts";

/** The model waits so long for the word of a server. One that is still starting goes on, and the next edit finds it ready. */
const PATIENCE_MS = 10_000;
const MOST_USERS = 5;
/** The index of the kernel reads no longer file either. */
const MOST_BYTES = 1 << 20;
/** One line to the kernel carries 4 MiB, and the question is more than the old texts. */
const MOST_OLD_BYTES = 3 << 20;

/** What came out of one look. `notLooked` is for the model: silence about these files would be taken for good news. */
interface Look {
  readonly problems: readonly Problem[];
  readonly notLooked: string | null;
}

const NOBODY_KNOWS =
  "[Not looked at: the files that use the changed ones, because nobody knows them. They can have new problems.]";

const notLookedAt = (count: number): string =>
  count === 1
    ? "[Not looked at: 1 more file that uses the changed ones. It can have new problems.]"
    : `[Not looked at: ${count} more files that use the changed ones. They can have new problems.]`;

const goneFrom = (count: number): string =>
  `[Not looked at: files that use what is gone from ${count} of the changed ones, because there is too much old text. They can have new problems.]`;

/** The old texts that one question can carry. */
function thatFit(texts: readonly { readonly path: string; readonly text: string }[]) {
  let room = MOST_OLD_BYTES;
  return texts.filter(({ path, text }) => {
    if (Buffer.byteLength(text) > MOST_BYTES) return false;
    const bytes = Buffer.byteLength(JSON.stringify({ path, text }));
    if (bytes > room) return false;
    room -= bytes;
    return true;
  });
}

export interface WatchOptions {
  readonly contract: Pick<TaskContract, "project">;
  readonly kernel: Pick<KernelAccess, "check">;
  readonly code: Pick<CodeAccess, "impact">;
  readonly servers: LanguageServers;
  readonly clock?: Clock;
  readonly patienceMs?: number;
}

export class DiagnosticsWatch implements EditWatch {
  readonly #options: WatchOptions;
  readonly #clock: Clock;
  readonly #patienceMs: number;
  /** One look at a time for each language: a server has one text for each file. */
  readonly #last = new Map<string, Promise<unknown>>();

  constructor(options: WatchOptions) {
    this.#options = options;
    this.#clock = options.clock ?? systemClock;
    this.#patienceMs = options.patienceMs ?? PATIENCE_MS;
  }

  async after(changes: readonly Change[], signal: AbortSignal): Promise<string | null> {
    if (signal.aborted) return null;
    const byLanguage = Map.groupBy(changes, ({ path }) => languageOf(path)?.server ?? "");
    byLanguage.delete("");
    const said = [...byLanguage].map(([name, mine]) => this.#look(name, mine, signal));
    const answers = (await Promise.all(said)).filter((text) => text !== null);
    return answers.length === 0 ? null : answers.join("\n");
  }

  async #look(
    name: string,
    changes: readonly Change[],
    signal: AbortSignal,
  ): Promise<string | null> {
    const over = new AbortController();
    const both = AbortSignal.any([signal, over.signal]);
    const before = this.#last.get(name) ?? Promise.resolve();
    const work = before.then(() => this.#twice(name, changes, both));
    this.#last.set(
      name,
      work.catch(() => undefined), // intentionally ignored: the answer below is made of it
    );
    const late = Promise.withResolvers<never>();
    const stopTimer = this.#clock.after(this.#patienceMs, () => {
      late.reject(new ToolError("ERR_CODE_SERVER_SLOW", "it needs more time", "none"));
    });
    const onAbort = () => late.reject(new ToolError("ERR_TOOL_STOPPED", "it was stopped", "none"));
    signal.addEventListener("abort", onAbort, { once: true });
    try {
      const { problems, notLooked } = await Promise.race([work, late.promise]);
      const lines = [described(problems), notLooked].filter((text) => text !== null);
      return lines.length === 0 ? null : lines.join("\n");
    } catch (error) {
      if (signal.aborted) return null;
      // The change is made. Whoever reads the answer must not take silence for "nothing is broken".
      const why = oneLine(messageOf(error), 200);
      return `[Not known whether this change causes problems: the language server for ${name} gave no answer. ${why}]`;
    } finally {
      stopTimer();
      signal.removeEventListener("abort", onAbort);
      over.abort();
    }
  }

  /** A server that breaks at the first look gets a second one, after a new start. */
  async #twice(name: string, changes: readonly Change[], signal: AbortSignal): Promise<Look> {
    try {
      return await this.#compare(name, changes, signal);
    } catch (error) {
      if (signal.aborted || codeOf(error, "") !== "ERR_CODE_SERVER_ENDED") throw error;
      return this.#compare(name, changes, signal);
    }
  }

  async #compare(name: string, changes: readonly Change[], signal: AbortSignal): Promise<Look> {
    const { servers } = this.#options;
    const server = await servers.get(name, signal);
    if (server === null) {
      const why = servers.missing().find(({ language }) => language === name);
      // A run without a server costs nobody a word. One that has lost its server must not look like one without problems.
      if (why?.isBroken === true) throw new ToolError("ERR_CODE_SERVER", why.why, "none");
      return { problems: [], notLooked: null };
    }
    const limits = { ms: this.#patienceMs, signal };
    const { texts: users, notLooked } = await this.#users(name, changes, signal);
    const all = [...changes.map(({ path }) => path), ...users.keys()];
    const old = changes.flatMap(({ path, before }) => (before === null ? [] : [{ path, before }]));
    const fate = (before: string | null) => (before === null ? "new" : "changed");
    let before: Problem[];
    let after: Problem[];
    try {
      for (const [path, text] of users) server.know(path, text);
      for (const { path, before } of old) server.know(path, before);
      before = await server.problems([...old.map(({ path }) => path), ...users.keys()], limits);
      for (const { path, after } of changes) server.know(path, after);
      server.moved(changes.map(({ path, before }) => ({ path, fate: fate(before) })));
      after = await server.problems(all, limits);
    } finally {
      // Others can change any file at any time, so the server goes on with what lies on the disk. Also when it was too slow.
      for (const path of all) server.forget(path);
    }
    const maps = new Map<string, LineMap>(
      changes.map(({ path, before, after }) => [path, lineMap(before ?? "", after)]),
    );
    const problems = newProblems(
      before,
      after,
      (path) => maps.get(path) ?? ((line) => ({ first: line, last: line, isSame: true })),
    );
    return { problems, notLooked };
  }

  /** Some files that use the changed ones, as far as this run may read them, and what to say about the others. */
  async #users(
    name: string,
    changes: readonly Change[],
    signal: AbortSignal,
  ): Promise<{ readonly texts: Map<string, string>; readonly notLooked: string | null }> {
    const { code, contract, kernel } = this.#options;
    const { root } = contract.project;
    // The files have their new content already. Somebody who uses what is gone from them is a user of the old one.
    const texts = changes.flatMap(({ path, before: text }) =>
      text === null ? [] : [{ path, text }],
    );
    const mine = texts.map(({ path }) => path);
    const before = thatFit(texts);
    const users = new Map<string, string>();
    let left = 0;
    if (mine.length === 0) return { texts: users, notLooked: null };
    try {
      const { callers, tests, more_test_files } = await code.impact(
        { paths: mine, before },
        1,
        signal,
      );
      const found = [...callers, ...tests].map(({ path }) => path);
      const others = new Set([...found, ...more_test_files]);
      for (const path of others) {
        if (mine.includes(path) || languageOf(path)?.server !== name) continue;
        // Counted already. Whoever looks at it takes it off again.
        left += 1;
        if (users.size >= MOST_USERS) continue;
        const absolute = join(root, path);
        const request = { permission: "fs_read", tool_class: "read", paths: [absolute] } as const;
        const { verdict } = await kernel.check({ ...request, paths: [absolute] }, signal);
        if (verdict !== "allow") continue;
        const file = await readTextFile({ absolute, relative: path });
        if (file !== null && file.text.length > MOST_BYTES) continue;
        left -= 1;
        // One that is gone uses nothing any more.
        if (file !== null) users.set(path, file.text);
      }
    } catch (error) {
      if (signal.aborted) throw error;
      // intentionally ignored: the changed files themselves are looked at in any case, and the answer says what is missing
      return { texts: users, notLooked: NOBODY_KNOWS };
    }
    const unknown = texts.length - before.length;
    const lines = left === 0 ? [] : [notLookedAt(left)];
    if (unknown > 0) lines.push(goneFrom(unknown));
    return { texts: users, notLooked: lines.length === 0 ? null : lines.join("\n") };
  }
}
