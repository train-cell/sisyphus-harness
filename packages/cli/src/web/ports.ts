/**
 * What the command `web` gives its server (plan Appendix C): the ways to the kernel, to the runs and to the files of the project. Everything
 * goes through the same functions as in the terminal, so the page has no rights of its own.
 */
import { join } from "node:path";
import type { Ports, Site } from "@harness/bff";
import type { ReviewPort } from "@harness/gateways/whatsapp";
import { isForOutside } from "@harness/orchestrator";
import { BRAND, KernelClient, Token } from "@harness/protocol";
import { NotAvailable, UsageError } from "../errors.ts";
import type { Io } from "../io.ts";
import { appHomeOf, KernelDoor, kernelFor } from "../kernel.ts";
import { giveName, readNames, takeName } from "../names.ts";
import { askForRun } from "../work/ask-for-run.ts";
import { oldText } from "../work/own-changes.ts";
import { type FoundProject, projectAt } from "../work/project.ts";
import { AgentsOfRuns } from "./agents.ts";
import { forksOf } from "./forks.ts";
import { ModelsNowReader } from "./models-now.ts";
import { recordNumbers } from "./numbers.ts";
import { alwaysPort } from "./permissions.ts";

/** So long the files are compared for the page, which waits a little longer. */
const LOOK_MS = 45_000;
/** The same for the question who uses the changed files. What has no answer by then stands in the order of git. */
const ORDER_MS = 30_000;

export function portsOf(
  io: Pick<Io, "env" | "interrupted">,
  found: FoundProject | null,
  site: Site,
): Ports {
  const recorded = recordNumbers(appHomeOf(io.env));
  const agents = new AgentsOfRuns();
  const models = new ModelsNowReader({
    appHome: appHomeOf(io.env),
    recorded: () => recorded.read(),
    load: async () => {
      try {
        // As for the numbers of the record: a page that looks starts no kernel.
        const system = await KernelClient.connect({ appHome: appHomeOf(io.env), as: "system" });
        try {
          return (await system.call("provider.now", {})).providers;
        } finally {
          system.close();
        }
      } catch {
        // intentionally ignored: no kernel answers now. The page says "not known" for the requests and shows the rest
        return null;
      }
    },
  });
  return {
    // Each session has a connection of its own, and it ends with the session.
    openKernel: () => new KernelDoor(io.env).owner(),
    command: BRAND.command,
    project:
      found === null
        ? null
        : {
            id: found.ref.project_id,
            name: found.ref.display_name,
            branch: async () => {
              try {
                return (await projectAt(found.ref.root, io.env)).branch;
              } catch {
                // intentionally ignored: without the folder or without git it is on no branch, and the page of the files says why
                return null;
              }
            },
          },
    root: found === null ? null : found.ref.root,
    // The setup of the person (models, providers, persona), read and written with the command's own rules.
    site,
    branch: ({ session_id }) => branchOf(io, session_id),
    // The names that the person gives conversations, kept where `sessions name` keeps them. A refused name answers with its reason.
    names: {
      read: () => readNames(appHomeOf(io.env)),
      give: async (session_id, words) => {
        try {
          return { name: await giveName(appHomeOf(io.env), session_id, words) };
        } catch (failure) {
          if (failure instanceof UsageError) return { refused: failure.message };
          throw failure;
        }
      },
      take: (session_id) => takeName(appHomeOf(io.env), session_id),
    },
    // The same rule as for `sessions` in the terminal, so the page and a phone have the same list.
    archived: () =>
      kernelFor(io.env)(async (kernel) => {
        const { outOfLists } = await import("../show/standing.ts");
        return outOfLists(kernel.appHome, () => kernel.system());
      }),
    needsTerminal: ({ contract }) => isForOutside(contract.privacy),
    always: alwaysPort(io),
    // The system connection is the runtime of this person. The page reads and writes the ledger through it.
    openSystem: () => new KernelDoor(io.env).system(),
    // A paired phone speaks for itself: the kernel knows it by the token that it gave this phone once, and by nothing else.
    openDevice: async (token) => {
      const door = new KernelDoor(io.env);
      await door.wake();
      const socketPath = join(door.appHome, "run", "kernel.sock");
      return KernelClient.connectWith({ socketPath, token: new Token(token) });
    },
    begin:
      found === null
        ? null
        : ({ goal, mode, local_only }) =>
            askForRun(
              io,
              found.ref.root,
              [
                ...["--mode", mode.replaceAll("_", "-")],
                ...(local_only === true ? ["--local-only"] : []),
              ],
              goal,
            ),
    // A message to a session goes on in it: the same run command, with the session given.
    ...(found === null
      ? {}
      : {
          continueRun: ({ session_id, goal, mode }) =>
            askForRun(
              io,
              found.ref.root,
              ["--session", session_id, ...(mode === undefined ? [] : ["--mode", mode])],
              goal,
            ),
        }),
    recorded: () => recorded.read(),
    modelsNow: () => models.read(),
    forks: forksOf(io),
    costsOf: async (run_id) => {
      const { costsOfRun } = await import("../work/split.ts");
      return kernelFor(io.env)(async (kernel) => costsOfRun(await kernel.system(), run_id));
    },
    agentsOf: (run_id) =>
      kernelFor(io.env)(async (kernel) => agents.of(await kernel.system(), run_id)),
    talk: talkTo(io),
    review: reviewFor(io),
    changes: async ({ run_id, contract }, written, signal) => {
      // No other command waits for the files of the interface in the terminal.
      const [{ Before }, { whyOf }, { foundBy }] = await Promise.all([
        import("../tui/changes.ts"),
        import("../tui/once-more.ts"),
        import("../work/found.ts"),
      ]);
      const { project, base_revision } = contract;
      const late = AbortSignal.timeout(LOOK_MS);
      const until = AbortSignal.any([signal, late]);
      try {
        return await kernelFor(io.env)(async (kernel) => {
          const found = await foundBy(await kernel.system(), run_id);
          return Before.clean(project.root, base_revision, until, found).changes(written);
        });
      } catch (error) {
        const why = late.aborted ? `it takes longer than ${LOOK_MS / 1_000} s` : whyOf(error);
        throw new NotAvailable(`the files of the project cannot be read: ${why}`);
      }
    },
    order: async ({ contract }, files, signal) => {
      const [{ weighed }, { gitIn }] = await Promise.all([
        import("../work/weight.ts"),
        import("@harness/context"),
      ]);
      const { project, base_revision: base } = contract;
      const git = gitIn(project.root, { signal, timeout: LOOK_MS });
      const isOld = ({ how }: (typeof files)[number]) => how !== "new" && base !== null;
      return kernelFor(io.env)(async (kernel) => {
        const { files: sorted, unknown } = await weighed({
          ...{ appHome: kernel.appHome, system: await kernel.system(), root: project.root, git },
          ...{ signal, patience: ORDER_MS },
          changes: {
            known: files.filter(isOld).map(({ path }) => path),
            fresh: files.filter((file) => !isOld(file)).map(({ path }) => path),
            before: (path) => (base === null ? Promise.resolve(null) : oldText(git, base, path)),
          },
        });
        return {
          files: sorted.map(({ file, place, users }) => ({ path: file, place, users })),
          unknown,
        };
      });
    },
  };
}

/** A change of the harness for a phone, by the same rules as for the messenger of the owner (plan §13 function 3, D67). */
function reviewFor(io: Pick<Io, "env">): NonNullable<Ports["review"]> {
  const appHome = appHomeOf(io.env);
  const withReview = <T>(ask: (review: ReviewPort) => Promise<T>): Promise<T> =>
    kernelFor(io.env)(async (kernel) => {
      const { reviewPort } = await import("../gateway/review.ts");
      return ask(reviewPort(await kernel.system(), appHome));
    });
  return {
    present: (candidate_id) => withReview((review) => review.present(candidate_id)),
    diff: (candidate_id) => withReview((review) => review.diff(candidate_id)),
  };
}

/** What the terminal says to a session too. Its own connection each time: one that was kept would not survive another kernel. */
function talkTo(io: Pick<Io, "env">): NonNullable<Ports["talk"]> {
  const withSystem = async <T>(act: (system: KernelClient) => Promise<T>): Promise<T> => {
    const kernel = new KernelDoor(io.env);
    try {
      return await act(await kernel.system());
    } finally {
      await kernel.close();
    }
  };
  return {
    steer: ({ session_id, run_id, text, key }) =>
      withSystem(async (system) => {
        const { SessionMessages } = await import("@harness/runtime");
        const messages = new SessionMessages(system, session_id);
        const sent = await messages.steer(run_id, text, key);
        // A run that had ended leaves them unread, and nobody else would read them.
        return sent.kind === "steer" || !(await messages.withdraw(sent.id));
      }),
    unread: ({ session_id, run_id }) =>
      withSystem(async (system) => {
        const { SessionMessages } = await import("@harness/runtime");
        const waiting = await new SessionMessages(system, session_id).waiting();
        return waiting.flatMap((message) =>
          message.kind === "steer" && message.runId === run_id
            ? [{ message_id: message.id, text: message.text }]
            : [],
        );
      }),
    forget: ({ session_id, run_id, message_id }) =>
      withSystem(async (system) => {
        const { SessionMessages } = await import("@harness/runtime");
        const messages = new SessionMessages(system, session_id);
        const isOfRun = (await messages.waiting()).some(
          (one) => one.kind === "steer" && one.runId === run_id && one.id === message_id,
        );
        return isOfRun && (await messages.withdraw(message_id));
      }),
    compact: ({ session_id, key }) =>
      withSystem(async (system) => {
        const { ShortenWishes } = await import("@harness/runtime");
        await new ShortenWishes(system, session_id).ask(key);
      }),
  };
}

/** Its own connection each time: one that was kept would not survive another kernel. */
async function branchOf(io: Pick<Io, "env">, session_id: string): Promise<string | null> {
  const kernel = new KernelDoor(io.env);
  try {
    const system = await kernel.system();
    return (await system.call("ledger.session_get", { session_id })).git_branch ?? null;
  } finally {
    await kernel.close();
  }
}
