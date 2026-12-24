/** What lies at a path. Null means that this program finds nothing there: there is nothing, or it may not look. */
import type { Stats } from "node:fs";
import { realpath, stat } from "node:fs/promises";

// intentionally ignored: whoever asks says what it means that nothing was found
export const lookAt = (path: string): Promise<Stats | null> => stat(path).catch(() => null);

// intentionally ignored: as above
export const realAt = (path: string): Promise<string | null> => realpath(path).catch(() => null);
