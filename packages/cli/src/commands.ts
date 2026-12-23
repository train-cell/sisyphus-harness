/** All commands. One that does not work yet is not here. */
import type { Command } from "./command.ts";
import { cancel } from "./commands/cancel.ts";
import { approve, deny } from "./commands/decide.ts";
import { doctor } from "./commands/doctor.ts";
import { fork } from "./commands/fork.ts";
import { history, sessions } from "./commands/history.ts";
import { importHome, importProject } from "./commands/import.ts";
import { explain, inspect } from "./commands/inspect.ts";
import { keyDelete, keySet, keyStatus } from "./commands/key.ts";
import { models, modelsFind, modelsUse } from "./commands/models.ts";
import { resume } from "./commands/resume.ts";
import { review } from "./commands/review.ts";
import { rollback } from "./commands/rollback.ts";
import { run, workOn } from "./commands/run.ts";
import { watch } from "./commands/watch.ts";

export const COMMANDS: readonly Command[] = [
  run,
  watch,
  review,
  approve,
  deny,
  cancel,
  resume,
  explain,
  inspect,
  fork,
  history,
  sessions,
  importProject,
  importHome,
  models,
  modelsFind,
  modelsUse,
  keySet,
  keyStatus,
  keyDelete,
  rollback,
  doctor,
  workOn,
];
