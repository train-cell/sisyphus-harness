/**
 * An error with a stable code. The message is for people and says how to go on. The path, when there is one, is a JSON pointer
 * into the value that was refused.
 */
export class CronError extends Error {
  readonly code: string;
  readonly path: string;

  constructor(code: string, message: string, path = "") {
    super(message);
    this.name = "CronError";
    this.code = code;
    this.path = path;
  }
}
