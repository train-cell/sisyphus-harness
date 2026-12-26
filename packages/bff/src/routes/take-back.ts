/**
 * Taking a change back (plan §10.4): what a person has changed by hand in the files of a part, and the way back itself. A person reads the
 * first before they say the second, and what they say names exactly what they have read.
 */
import { boolOptionalIn, type Fields, textIn } from "../body.ts";
import { ApiError, badRequest } from "../errors.ts";
import { change, idOf, read } from "../kernel.ts";
import type { Session } from "../sessions.ts";
import { of } from "./setup.ts";
import { type App, answer, route, type Server } from "./web.ts";

const LONGEST_REASON = 200;
/** The changes of one part that are asked for at once. */
const PAGE = 200;
/** More changes than that stand on none, and a longer list is no list that a person has read. */
const MOST_LATER = 500;

export function takeBackRoutes(app: App, server: Server): void {
  // The files of a part as they lie there now, against the version that the harness has written. Reading only.
  route(app, server, "GET", "/api/v1/evolve/edits/:artifactId", async (c) =>
    answer(c, await of(server, "editsOfPart")(idOf(c.req.param("artifactId") ?? ""))),
  );

  // A rollback takes back the one change that the person looked at: the page names it with its digest. Without a name it is the promoted
  // version of the part, and a version that was promoted meanwhile is not taken back. The look is inside the command, so the same command
  // gives the same answer.
  route(app, server, "POST", "/api/v1/evolve/rollback/:artifactId", async (c, session, input) => {
    const artifact_id = idOf(c.req.param("artifactId") ?? "");
    const { fields } = input;
    const reason = textIn(fields, "reason", LONGEST_REASON);
    const candidate_sha256 = digestIn(
      fields,
      "candidate_sha256",
      "the digest of the version that goes back",
    );
    const named =
      fields.candidate_id === undefined ? null : idOf(textIn(fields, "candidate_id", 128));
    const later = laterIn(fields);
    const with_later =
      later === null ? (boolOptionalIn(fields, "with_later") ?? false) : later.length > 0;
    const seen = editsIn(fields);
    return answer(
      c,
      await server.commands.once(
        session,
        input.commandId,
        { act: "rollback", artifact_id, named, candidate_sha256, reason, with_later, later, seen },
        "asks",
        async () => {
          const found = await (named === null
            ? promotedOf(session, artifact_id)
            : namedOf(session, artifact_id, named));
          if (found.candidate_sha256 !== candidate_sha256)
            throw stale("another version was promoted meanwhile. Look at the page again");
          if (later !== null) await onlyTheseLater(session, found.candidate_id, later);
          // Only the edit that the person has seen is overwritten: a file edited once more is refused, and nothing is written.
          const drift = await read(session.kernel, (kernel) =>
            kernel.call("store.check_drift", { artifact_id }),
          );
          const lets = seen !== null && drift.drifted;
          if (lets && drift.live !== seen.sha256)
            throw stale("the file was edited again since you looked. Look at the page again");
          const story = await change(session.kernel, (kernel) =>
            kernel.call("promotion.roll_back", {
              command_id: input.commandId,
              candidate_id: found.candidate_id,
              reason,
              with_later,
              ...(lets ? { edited_sha256: seen.sha256 } : {}),
            }),
          );
          // The kernel keeps the copy of the edits under the digest of the edit, in the store of the app home. Of deleted files there is none.
          const drift_copy =
            lets && seen.sha256 !== null
              ? `store/artifacts/${artifact_id}/drift/${seen.sha256}`
              : null;
          return { ...story, drift_copy };
        },
      ),
    );
  });
}

const stale = (why: string) => new ApiError(409, "ERR_STALE_BASE", why);

function digestIn(fields: Fields, name: string, what: string): string {
  const digest = textIn(fields, name, 64);
  if (!/^[0-9a-f]{64}$/.test(digest)) throw badRequest(`${name} has to be ${what}, 64 hex letters`);
  return digest;
}

/** The edits that the person lets go, by the digest that they have seen. Null inside: the files were deleted. Null: nothing is let go. */
function editsIn(fields: Fields): { readonly sha256: string | null } | null {
  if (boolOptionalIn(fields, "force_overwrite_drift") !== true) return null;
  return {
    sha256:
      fields.edited_sha256 === null
        ? null
        : digestIn(
            fields,
            "edited_sha256",
            "the digest of the edited file, or null when it is gone",
          ),
  };
}

/** The later changes that the page has shown to the person. Null: it has said nothing about them. */
function laterIn({ later }: Fields): string[] | null {
  if (later === undefined) return null;
  if (!Array.isArray(later) || later.length > MOST_LATER || later.some((one) => !isText(one)))
    throw badRequest(`later has to be a list of at most ${MOST_LATER} IDs of changes`);
  return later as string[];
}

const isText = (value: unknown): value is string => typeof value === "string" && value !== "";

/** Another change can have come after the look. It would go back too, and the person has not said yes to that. */
async function onlyTheseLater(
  session: Session,
  candidate_id: string,
  seen: readonly string[],
): Promise<void> {
  const story = await read(session.kernel, (kernel) =>
    kernel.call("promotion.rollout", { candidate_id }),
  );
  const others = story.later.filter((id) => !seen.includes(id));
  if (others.length > 0)
    throw new ApiError(
      409,
      "ERR_LATER_CHANGES",
      `these changes came after your look and would go with it: ${others.slice(0, 5).join(", ")}`,
    );
}

interface Named {
  readonly candidate_id: string;
  readonly candidate_sha256: string;
}

/** The promoted version of one part: the one that a rollback takes back. A part with none has nothing to take back. */
async function promotedOf(session: Session, artifact_id: string): Promise<Named> {
  const page = await read(session.kernel, (kernel) =>
    kernel.call("promotion.candidates", { artifact_id, status: "promoted", limit: 1 }),
  );
  const [promoted] = page.items;
  if (promoted === undefined)
    throw new ApiError(
      409,
      "ERR_INVALID_TRANSITION",
      "no version of this part is promoted, so there is nothing to roll back",
    );
  return promoted.candidate;
}

/** One change of the part, also when its record does not read: that is one more reason to take it back. */
async function namedOf(session: Session, artifact_id: string, id: string): Promise<Named> {
  let cursor: string | null = null;
  do {
    const page = await read(session.kernel, (kernel) =>
      kernel.call("promotion.candidates", { artifact_id, limit: PAGE, cursor }),
    );
    const all = [...page.items.map(({ candidate }) => candidate), ...page.unreadable];
    const found = all.find(({ candidate_id }) => candidate_id === id);
    if (found !== undefined) return found;
    cursor = page.next_cursor;
  } while (cursor !== null);
  throw new ApiError(404, "ERR_NOT_FOUND", "this part has no such change");
}
