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

export const workerOf = (name: ExternalName): ExternalWorker => WORKERS[name];
