/** The fork for the page: the look of the command `fork`, and the command itself when the files of the turn come along. */
import type { ForkedFiles, Forks } from "@harness/bff";
import { fork } from "../commands/fork.ts";
import { UsageError } from "../errors.ts";
import type { Io } from "../io.ts";
import { kernelFor } from "../kernel.ts";
import { carryAim } from "../work/aim.ts";
import { askCommand } from "../work/ask-for-run.ts";
import { lookAtFork, turnAt } from "../work/fork-look.ts";
import { carryStyle } from "../work/style.ts";

interface Said extends Omit<ForkedFiles, "copy"> {
  readonly copy: {
    readonly folder: string;
    readonly branch: string;
    readonly done: Readonly<Record<"kept" | "unknown" | "failed", ForkedFiles["copy"]["left"]>>;
  };
}

export function forksOf(io: Pick<Io, "env" | "interrupted">): Forks {
  const withKernel = kernelFor(io.env);
  return {
    look: (at) => withKernel((kernel) => lookAtFork(kernel, io.env, at)),
    carry: (from, to) =>
      withKernel(async ({ appHome }) => {
        await carryAim(appHome, from, to);
        await carryStyle(appHome, from, to);
      }),
    withFiles: async (at) => {
      const found = await withKernel(async (kernel) => turnAt(await kernel.system(), at));
      if (found === null) throw new UsageError("nothing of this turn was kept");
      const { run_id, contract } = found.told.run;
      const said = await askCommand<Said>(io, contract.project.root, fork, [
        ...[run_id, "--turn", String(found.turn), "--files", "--json"],
      ]);
      const { session_id, gaps, copy } = said;
      const { kept, unknown, failed } = copy.done;
      const left = [...kept, ...unknown, ...failed].map(({ path, why }) => ({ path, why }));
      return {
        ...{ session_id, gaps, is_partial: gaps.length + left.length > 0 },
        copy: { folder: copy.folder, branch: copy.branch, left },
      };
    },
  };
}
