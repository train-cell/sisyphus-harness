export type OrchestratorCode =
  /** A way of working that nobody has switched on. */
  | "ERR_WAY_OFF"
  /** The parts of a task cannot be worked on as they are written. */
  | "ERR_PARTS"
  /** The record of the board cannot be followed. */
  | "ERR_BOARD"
  /** Git did not do what the stage needs. */
  | "ERR_STAGE"
  | "ERR_SCRIPT";

export class OrchestratorError extends Error {
  readonly code: OrchestratorCode;

  constructor(code: OrchestratorCode, message: string) {
    super(message);
    this.code = code;
  }
}
