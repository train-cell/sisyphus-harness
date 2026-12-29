/** Errors of the command line itself. */

/** For whoever may have typed a key into a command. */
export const KEY_IS_KNOWN =
  "If a word of this command was a key, take a new one from whoever gave it to you: it stands in the history of your shell now, and other programs can have read it";

/** The request is wrong. The message says what is wrong and, where it helps, what is right. */
export class UsageError extends Error {
  readonly code: string = "ERR_USAGE";
}

/** Nobody has chosen a model. It has a code of its own, so that the page can say it in its language and lead to the search for one. */
export class NoModel extends UsageError {
  override readonly code = "ERR_NO_MODEL";
}

/** Nothing can go on without a person, and there is none at this terminal. */
export class PersonNeeded extends Error {
  readonly code = "ERR_INPUT_REQUIRED";
}

/** A limit of the owner or of the person is in the way, and nothing was sent. */
export class BudgetGone extends Error {
  readonly code = "ERR_BUDGET_EXHAUSTED";
}

/** A run was made, and the program that should work on it could not begin. The message says how the run stands now. */
export class NotBegun extends Error {
  readonly code = "ERR_NOT_BEGUN";
}

/** The person has pressed Ctrl-C. The message says how things stand now. */
export class Interrupted extends Error {
  readonly code = "ERR_INTERRUPTED";
}

/** A request that is right and is refused all the same: a program of the harness says no, or the work is in a state that does not allow it. The code
 * names the reason, and the exit codes know it. The message says what to do. */
export class Refused extends Error {
  readonly code: string;
  /** What a program needs to go on, such as each place that was found. `--json` gives it beside the message. */
  readonly more?: object;

  constructor(code: string, message: string) {
    super(message);
    this.code = code;
  }
}

/**
 * A refusal of `plugin`, with what the command knows of it. Before every failure was an `error`, these commands gave `refused` with the code and such
 * facts at the top of their value. A program can have read that, so both stand there.
 */
export class PluginRefused extends Error {
  readonly code: string;
  readonly facts: object;
  /** 1: a check failed. 2: the request is not valid. */
  readonly exit: 1 | 2;

  /** Some words begin with the code, and every failure ends with it. */
  constructor(code: string, message: string, facts: object = {}, exit: 1 | 2 = 2) {
    super(message.startsWith(`${code}: `) ? message.slice(code.length + 2) : message);
    this.code = code;
    this.facts = facts;
    this.exit = exit;
  }
}

/** A part that this command needs is not there. The message names the next step. */
export class NotAvailable extends Error {
  readonly code = "ERR_UNAVAILABLE";
}
