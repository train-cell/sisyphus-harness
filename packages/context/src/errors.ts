/** The error type of this package. The code is stable, and the message is for people and never holds a secret. */
export class ContextError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = "ContextError";
    this.code = code;
  }
}
