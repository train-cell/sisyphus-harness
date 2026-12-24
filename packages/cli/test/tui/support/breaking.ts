/**
 * Loaded before the program (`node --import`): it breaks the program itself when certain words are typed, as an error in it would. The
 * words are in `breaking-words.ts`, because a test that loaded this file would break itself.
 */
import { ELSEWHERE, IN_DRAWING } from "./breaking-words.ts";

const { prototype } = Intl.Segmenter;
const { segment } = prototype;
prototype.segment = function broken(this: Intl.Segmenter, text: string) {
  if (text.includes(IN_DRAWING)) throw new Error("the drawing is broken");
  if (text.includes(ELSEWHERE)) {
    setTimeout(() => {
      throw new Error("something else is broken");
    });
  }
  return segment.call(this, text);
};
