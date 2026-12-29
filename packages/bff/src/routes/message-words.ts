/**
 * The words of a message, with the pictures that go along (plan §14). A picture becomes the mark in the words by which a run finds it. So it goes to a new
 * task, to one that works and to one that waits in the same way.
 */
import { type Fields, textIn } from "../body.ts";
import { ApiError, badRequest } from "../errors.ts";
import { MOST_GIVEN_PICTURES } from "../picture-wire.ts";
import { of } from "./setup.ts";
import type { Server } from "./web.ts";

const ID = /^[0-9a-f]{12}$/;

/**
 * The words of a message with the marks of its pictures behind them. With a picture there may be no word. A picture that is not there any more is said
 * now, before anything begins.
 */
export async function wordsIn(
  server: Server,
  fields: Fields,
  name: string,
  most: number,
): Promise<string> {
  const ids = idsIn(fields.pictures);
  if (ids.length === 0) return textIn(fields, name, most);
  const words = fields[name] === "" ? [] : [textIn(fields, name, most)];
  const marks = await of(server, "pictures").marks(ids);
  if (marks === null)
    throw new ApiError(
      409,
      "ERR_PICTURE_GONE",
      "a picture of this message is not kept any more. Take it out, and put it in again",
    );
  return [...words, ...marks].join(" ");
}

function idsIn(value: Fields[string]): readonly string[] {
  if (value === undefined) return [];
  if (!Array.isArray(value) || !value.every((id) => typeof id === "string" && ID.test(id)))
    throw badRequest("pictures has to be a list of the IDs that POST /pictures has given");
  if (value.length > MOST_GIVEN_PICTURES)
    throw new ApiError(
      400,
      "ERR_MANY_PICTURES",
      `${MOST_GIVEN_PICTURES} pictures go along with one message at most`,
    );
  return [...new Set(value as readonly string[])];
}
