/** The six direct tools of the plan (§7.2), in the order in which the model sees them. */
export const READ = "read";
export const EDIT = "edit";
export const WRITE = "write";
export const BASH = "bash";
export const CODE = "code";
export const TOOL_SEARCH = "tool_search";
export const JOB = "job";
/** What a formatter makes of an edit. It stands in the record, and no model can call it. */
export const FORMATTED = "format";

export const CORE_TOOLS: readonly string[] = [READ, EDIT, WRITE, BASH, CODE, TOOL_SEARCH];
export const CORE = "core";
