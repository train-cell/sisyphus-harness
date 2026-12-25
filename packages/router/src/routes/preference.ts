/**
 * What the three preferences of a person change (plan §8.2, H8): how much is spent and how widely the result is checked. What a run may do
 * is not in this file, and nothing here can say it.
 */
import type { Preference } from "./route.ts";

export interface Effort {
  /** The size of the budget when the person has not said one. */
  readonly budget: "small" | "balanced" | "large";
  /** Repeats of a failed request that all requests of a run share. */
  readonly sharedRetries: number;
  /** What the model reads of one result. The rest stays within reach. */
  readonly toolOutputBytes: number;
  /** The tests of the whole project have to pass, also when the person has named a smaller check. */
  readonly widerChecks: boolean;
  /** Somebody who has not made a change looks at it before the task is called done. */
  readonly review: boolean;
  /** For the model, at the end of what it is told about its work. */
  readonly words: string;
}

export const EFFORTS: Readonly<Record<Preference, Effort>> = {
  economy: {
    budget: "small",
    sharedRetries: 3,
    toolOutputBytes: 8_192,
    widerChecks: false,
    review: false,
    words:
      "Spend little: read only what the task needs, and run the checks that the change touches. When something is missing that only the user knows, say so at once.",
  },
  balanced: {
    budget: "balanced",
    sharedRetries: 8,
    toolOutputBytes: 16_384,
    widerChecks: false,
    review: false,
    words: "",
  },
  thorough: {
    budget: "large",
    sharedRetries: 8,
    toolOutputBytes: 16_384,
    widerChecks: true,
    review: true,
    words:
      "Be thorough: look at who uses what you change, also in other parts of the project, and run the wider tests before you call it done.",
  },
};
