/** An error of the plugin SDK. `code` is stable and names the rule that refused; `message` is safe to show. */
export type OrganErrorCode =
  | "ERR_MANIFEST"
  | "ERR_KIND"
  | "ERR_COMPATIBILITY"
  | "ERR_RING_TOO_LOW"
  | "ERR_RING_NOT_ALLOWED"
  | "ERR_RIGHT_UNKNOWN"
  | "ERR_RIGHT_NOT_DECLARED"
  | "ERR_RIGHT_WITHDRAWN"
  | "ERR_NOT_LOADED"
  | "ERR_SESSION_CLOSED"
  | "ERR_SCOPE_UNSUPPORTED"
  | "ERR_LINK"
  | "ERR_NOT_A_FILE"
  | "ERR_NOT_A_FOLDER"
  | "ERR_EMPTY_FOLDER"
  | "ERR_FILE_NAME"
  | "ERR_FILE_UNREADABLE"
  | "ERR_TOO_LARGE"
  | "ERR_ENCODING"
  | "ERR_HIDDEN_CHARACTER"
  | "ERR_SECRET"
  | "ERR_PERSONAL_DATA"
  | "ERR_DIGEST"
  | "ERR_PACKAGE_EXISTS"
  | "ERR_PACKAGE_DRIFT"
  | "ERR_TEST_COMMAND"
  | "ERR_PROMPT_BUDGET"
  | "ERR_CASES"
  | "ERR_TOO_FEW_NEGATIVE"
  | "ERR_NO_END"
  | "ERR_LICENSE"
  | "ERR_RIGHT_CHANGED"
  | "ERR_OTHER_PLUGIN"
  | "ERR_TOOLS"
  | "ERR_ADDRESS"
  | "ERR_INDEX"
  | "ERR_NO_INDEX"
  | "ERR_NOT_LISTED"
  | "ERR_WITHDRAWN"
  | "ERR_ONLY_OURS";

export class OrganError extends Error {
  readonly code: OrganErrorCode;

  constructor(code: OrganErrorCode, message: string) {
    super(message);
    this.name = "OrganError";
    this.code = code;
  }
}
