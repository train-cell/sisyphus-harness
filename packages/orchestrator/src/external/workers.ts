/** The programs of others that can be a worker. There are no more than these, and each one is off until its owner switches it on. */
import { claude } from "./claude.ts";
import { codex } from "./codex.ts";
import type { ExternalWorker } from "./worker.ts";

const WORKERS = { claude, codex } as const satisfies Readonly<Record<string, ExternalWorker>>;

export type ExternalName = keyof typeof WORKERS;
export const EXTERNAL_WORKERS = Object.keys(WORKERS) as readonly ExternalName[];

export const isExternal = (name: string): name is ExternalName => Object.hasOwn(WORKERS, name);

/** Whether this name in the privacy rule of a task stands for the maker of such a program. */
export const isOutside = (provider: string): boolean =>
  Object.values(WORKERS).some((worker) => worker.provider === provider);

/** Whether the task belongs to a program of somebody else: it may use nothing but the maker of that program. */
export const isForOutside = ({ allowed_providers }: { allowed_providers: readonly string[] }) =>
  allowed_providers.length > 0 && allowed_providers.every(isOutside);

export const workerOf = (name: ExternalName): ExternalWorker => WORKERS[name];
