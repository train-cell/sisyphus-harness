export type RouterCode = "ERR_FAMILY" | "ERR_PROFILE_FILE" | "ERR_ROUTER_RULES";

export class RouterError extends Error {
  readonly code: RouterCode;

  constructor(code: RouterCode, message: string) {
    super(message);
    this.code = code;
  }
}
