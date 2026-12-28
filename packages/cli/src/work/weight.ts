/**
 * In which order a person reads the files of a change: first what other files use, the most used first, because a mistake there reaches the
 * furthest; then the rest; and last what a program has written, such as a lock file. The index of the code knows who uses what (plan §7.5).
 */
import { createHash, randomUUID } from "node:crypto";
import { join } from "node:path";
import type { GitRunner } from "@harness/context";
import type { KernelClient } from "@harness/protocol";
import { KernelCode, ToolError } from "@harness/tools";
import { messageOf } from "../cause.ts";
import { lookAt } from "../look-at.ts";
import { endRun, NO_WORK, ownSession } from "./account.ts";
import { aboutAll, type OwnChanges } from "./own-changes.ts";

export interface Weighed {
  readonly file: string;
  readonly place: "used" | "alone" | "made";
  /** So many other files use it, or used it before the change. Null when nobody could say. */
  readonly users: number | null;
  readonly is_gone: boolean;
}

export interface Weights {
  readonly files: readonly Weighed[];
  /** Why the index did not say who uses some of them, or null when it has said it of all. */
  readonly unknown: string | null;
}

export interface WeighOptions {
  readonly appHome: string;
  readonly system: KernelClient;
  readonly root: string;
  readonly git: GitRunner;
  readonly changes: Pick<OwnChanges, "known" | "fresh" | "before">;
  readonly signal: AbortSignal;
  /** After this time the order is shown without the rest. Without it a minute. */
  readonly patience?: number;
}

/**
 * The name of the session of each folder, and of the project that it is for the kernel. It is not the ID that the project has: a rewind gives way to
 * every open run of its project, and this one is none of the person.
 */
const nameOf = (root: string): string =>
  `changes-order-${createHash("sha256").update(root).digest("hex").slice(0, 16)}`;
const WAIT_MS = 10_000;
/** The first question makes the index of a large project. */
const PATIENCE_MS = 60_000;
/** Of a change with more files than this only the first ones are asked about. */
const MOST_ASKED = 100;

/** What a tool writes and nobody reads line by line. */
const MADE =
  /(?:^|\/)(?:package-lock\.json|npm-shrinkwrap\.json|pnpm-lock\.yaml|yarn\.lock|bun\.lockb?|deno\.lock|Cargo\.lock|uv\.lock|poetry\.lock|Pipfile\.lock|pdm\.lock|Gemfile\.lock|composer\.lock|go\.sum|flake\.lock|gradle\.lockfile|Package\.resolved)$|\.(?:min\.(?:js|css)|map|snap)$|(?:^|\/)(?:node_modules|vendor|dist)\//u;

export async function weighed(options: WeighOptions): Promise<Weights> {
  const { root, changes } = options;
  const all = [...changes.known, ...changes.fresh];
  const made = await madeOf(options.git, all, options.signal);
  const open = all.filter((file) => !made.has(file));
  const { users, unknown } = await usersOf(options, open);
  const files = await Promise.all(
    all.map(async (file): Promise<Weighed> => {
      const count = users.get(file) ?? null;
      const place = made.has(file) ? "made" : (count ?? 0) > 0 ? "used" : "alone";
      return { file, place, users: count, is_gone: (await lookAt(join(root, file))) === null };
    }),
  );
  const rank = { used: 0, alone: 1, made: 2 } as const;
  // Files of the same weight stay in the order of git.
  const sorted = files.toSorted(
    (a, b) => rank[a.place] - rank[b.place] || (b.users ?? 0) - (a.users ?? 0),
  );
  return { files: sorted, unknown };
}

/** Made by a program: known by its name, or because the project says so to git (`linguist-generated`). */
async function madeOf(
  git: GitRunner,
  files: readonly string[],
  signal: AbortSignal,
): Promise<ReadonlySet<string>> {
  const made = new Set(files.filter((file) => MADE.test(file)));
  const said = await aboutAll(files, (some) =>
    git(["check-attr", "-z", "linguist-generated", "--", ...some]),
  ).catch(() => {
    signal.throwIfAborted();
    // intentionally ignored: a folder without git has told nobody more than the names say
    return "";
  });
  const parts = said.split("\0");
  for (let at = 0; at + 2 < parts.length; at += 3)
    if (["set", "true"].includes(parts[at + 2] ?? "")) made.add(parts[at] ?? "");
  return made;
}

async function usersOf(
  { appHome, system, root, changes, signal, patience = PATIENCE_MS }: WeighOptions,
  files: readonly string[],
): Promise<{ readonly users: ReadonlyMap<string, number>; readonly unknown: string | null }> {
  const users = new Map<string, number>();
  if (files.length === 0) return { users, unknown: null };
  const enough = AbortSignal.any([signal, AbortSignal.timeout(patience)]);
  const own = `changes-${randomUUID().slice(0, 12)}`;
  // One look at a time: whoever holds this lock knows that a run which is open in the session belongs to nobody any more.
  const alone = { locks: [{ kind: "project" as const, name: nameOf(root) }], owner: own };
  try {
    await system.call("guards.acquire_lock", { ...alone, wait_ms: WAIT_MS });
    try {
      const run = await openRun(system, own, root);
      const code = await KernelCode.connect({ appHome, run });
      try {
        for (const file of files.slice(0, MOST_ASKED)) {
          const text = await changes.before(file);
          const about = {
            paths: [file],
            ...(text === null ? {} : { before: [{ path: file, text }] }),
          };
          const known = await code.impact(about, 1, enough).catch(nothingKnown);
          const { callers, tests, more_test_files } = known;
          const found = new Set<string>([
            ...[...callers, ...tests].map(({ path }) => path),
            ...more_test_files,
          ]);
          found.delete(file);
          users.set(file, found.size);
        }
      } finally {
        code.close();
        await endRun(system, own, "the question about the change is answered");
      }
    } finally {
      await system.call("guards.release_lock", alone);
    }
  } catch (error) {
    signal.throwIfAborted();
    // The order without it is still better than none, and the person hears what is missing.
    const why = enough.aborted ? `it took more than ${patience / 1_000} s` : messageOf(error);
    return { users, unknown: why };
  }
  const left = files.length - MOST_ASKED;
  const rest = left === 1 ? "one more file was" : `${left} more files were`;
  return { users, unknown: left > 0 ? `${rest} not asked about` : null };
}

const NOTHING_KNOWN = { callers: [], tests: [], more_test_files: [] } as const;

/** A new text, a picture or an empty file: the index has nothing of it, so it knows of nobody who uses it. That says nothing about the other files. */
function nothingKnown(error: unknown): typeof NOTHING_KNOWN {
  if (error instanceof ToolError && ["ERR_CODE_LANGUAGE", "ERR_CODE_UNKNOWN"].includes(error.code))
    return NOTHING_KNOWN;
  throw error;
}

async function openRun(system: KernelClient, run_id: string, root: string) {
  const name = nameOf(root);
  await ownSession(system, name, name);
  const left = await system.call("run.list", { session_id: name, open: true, limit: 500 });
  for (const one of left.runs)
    await endRun(system, one.run_id, "the command that began it was killed");
  const { run } = await system.call("run.submit", {
    command_id: `${run_id}.submit`,
    // Not the person's, so no list shows it as a task. A run of the calendar may do only what its job names.
    origin_id: "eval_run",
    contract: {
      ...{ ...NO_WORK, run_id, session_id: name },
      project: { project_id: name, root, display_name: "changes" },
      goal: "Say who uses the files of a change.",
      acceptance_checks: [
        {
          check_id: "order",
          kind: "person",
          description: "a person reads the change",
          target: "check-changes",
          required: true,
        },
      ],
      tool_classes: ["read", "search"],
    },
  });
  return run;
}
