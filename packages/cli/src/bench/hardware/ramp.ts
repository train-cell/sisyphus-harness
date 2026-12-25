/** How many of one thing work at the same time before each of them becomes slower. */
import { middle } from "./numbers.ts";

/** Half as long again. Less than that is what the clock of a busy computer does by itself. */
export const SLOWER = 1.5;
/** So many programs of the measurement stay below 2 GB of memory together. */
const TOP = 24;
const STEPS = [1, 2, 3, 4, 6, 8, 12, 16, 20, TOP];

/** The numbers to try on a computer with so many cores. More programs than cores only wait for each other. */
export function levelsFor(cores: number): number[] {
  const top = Math.min(cores, TOP);
  return [...STEPS.filter((step) => step < top), top];
}

export interface Climb {
  readonly levels: readonly number[];
  /** Lets so many work at the same time, and says how long each one took. */
  readonly run: (atOnce: number) => Promise<readonly number[]>;
  /** False when there is no time or no room for a level. What was reached until then counts. */
  readonly goesOn: (atOnce: number) => Promise<boolean>;
}

/** The highest level where the one in the middle did not take much longer than one alone. */
export async function climb({ levels, run, goesOn }: Climb): Promise<number> {
  const alone = middle([...(await run(1)), ...(await run(1)), ...(await run(1))]);
  let best = 1;
  for (const level of levels.filter((one) => one > 1)) {
    if (!(await goesOn(level)) || middle(await run(level)) > alone * SLOWER) break;
    best = level;
  }
  return best;
}
