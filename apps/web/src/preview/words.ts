import { wordsOf } from "../words/index.ts";
import { el, en } from "./texts.ts";

export type { PreviewWords } from "./texts.ts";
export const usePreviewWords = wordsOf(en, el);
