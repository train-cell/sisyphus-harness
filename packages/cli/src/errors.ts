/** Errors of the command line itself. */

/** The request is wrong. The message says what is wrong and, where it helps, what is right. */
export class UsageError extends Error {
  readonly code = "ERR_USAGE";
}

/** Nothing can go on without a person, and there is none at this terminal. */
export class PersonNeeded extends Error {
  readonly code = "ERR_INPUT_REQUIRED";
}

/** The person has pressed Ctrl-C. The message says how things stand now. */
export class Interrupted extends Error {
  readonly code = "ERR_INTERRUPTED";
}

/** A part that this command needs is not there. The message names the next step. */
export class NotAvailable extends Error {
  readonly code = "ERR_UNAVAILABLE";
}
