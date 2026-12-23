/**
 * An error with a stable code, such as ERR_REPLAY_EXHAUSTED. The message is for people and never
 * holds a secret. The path, when there is one, is a JSON pointer into the value that was refused.
 */
export class TestkitError extends Error {
  readonly code: string;
  readonly path: string;

  constructor(code: string, message: string, path = "") {
    super(`${code}: ${message}`);
    this.name = "TestkitError";
    this.code = code;
    this.path = path;
  }
}
