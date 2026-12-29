/** Files with speech in them: a program of the person hears it, and `read` shows the words. */
import { extname } from "node:path";
import type { DocumentReader } from "./document.ts";

/**
 * Gives the words in a sound and, as notes, where they are from. It throws a `ToolError` when nothing was heard. Its shape is the one of a document:
 * both are a text that does not stand in the file.
 */
export type SoundReader = DocumentReader;

/** As much as the program of this computer takes (`python/harness_voice/sound.py`). */
export const MAX_SOUND_BYTES = 25 << 20;
/** Five minutes to understand and one to convert, and a little more. A file of ten minutes needs a good part of that on a small computer. */
export const HEARING_MS = 390_000;

const ENDINGS = new Set([".wav", ".mp3", ".m4a", ".ogg"]);

export const isSound = (path: string): boolean => ENDINGS.has(extname(path).toLowerCase());
