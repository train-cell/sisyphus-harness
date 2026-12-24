/** An error of the plugin SDK. `code` is stable and names the rule that refused; `message` is safe to show. */
export type OrganErrorCode =
  | "ERR_MANIFEST"
  | "ERR_KIND"
  | "ERR_RING_TOO_LOW"
  | "ERR_RIGHT_UNKNOWN"
  | "ERR_RIGHT_NOT_DECLARED"
  | "ERR_LINK"
  | "ERR_NOT_A_FILE"
  | "ERR_NOT_A_FOLDER"
  | "ERR_EMPTY_FOLDER"
  | "ERR_FILE_NAME"
  | "ERR_HIDDEN_CHARACTER"
  | "ERR_SECRET"
  | "ERR_PERSONAL_DATA"
  | "ERR_DIGEST"
  | "ERR_PACKAGE_EXISTS"
  | "ERR_PACKAGE_DRIFT";

export class OrganError extends Error {
  readonly code: OrganErrorCode;

  constructor(code: OrganErrorCode, message: string) {
    super(message);
    this.name = "OrganError";
    this.code = code;
  }
}
