/** An error of the gateway layer. The code is stable; the message is safe to show and holds no secret. */
export class GatewayError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(`${code}: ${message}`);
    this.name = "GatewayError";
    this.code = code;
  }
}
