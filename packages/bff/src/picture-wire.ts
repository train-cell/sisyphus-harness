/** The pictures that a person puts into a message field, for the server and for both pages. Nothing of Node may stand here. */

/** So many go along with one message, as many as other things that a person attaches. */
export const MOST_GIVEN_PICTURES = 8;
/** The most bytes of one, as the person has it. A photo of a telephone has two to five million. */
export const MOST_GIVEN_BYTES = 8 << 20;
/** The same as the page sends it: base64 in JSON, with the other fields. */
export const MOST_PICTURE_BODY = Math.ceil(MOST_GIVEN_BYTES / 3) * 4 + 1_000;

/** A picture as it was made anew and kept. A message names it by its ID, and no page hears where it lies. */
export interface GivenPicture {
  readonly id: string;
  readonly width: number;
  readonly height: number;
}
