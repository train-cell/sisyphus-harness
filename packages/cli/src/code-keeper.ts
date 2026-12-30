/**
 * Loads all of the program once, so that its compiled code is kept, and does nothing else. The end of a program that found none starts it
 * (`code-cache.ts`), and nobody waits for it. Node.js writes each file under another name first, so a program that starts meanwhile sees whole ones only.
 */
import { existsSync, writeFileSync } from "node:fs";
import { enableCompileCache, flushCompileCache } from "node:module";
import { constants, setPriority } from "node:os";
import process from "node:process";
import { codePlace } from "./code-cache.ts";

const place = codePlace(process.env);
if (place !== null) {
  // Whatever else this computer does is worth more.
  try {
    setPriority(constants.priority.PRIORITY_LOW);
  } catch {
    // intentionally ignored: whoever has started the program with `nice` can have given it less than that already
  }
  enableCompileCache(place.folder);
  await import("./main.ts");
  // The interface knows every command. The other two are what a program loads only when it needs them.
  await import("./tui/session.ts");
  await import("./tui/screen/screen.ts");
  const { loadClients } = await import("@harness/runtime");
  await loadClients();
  // A home that is gone by now is not begun anew.
  if (existsSync(place.mark)) {
    flushCompileCache();
    writeFileSync(place.mark, "kept", { mode: 0o600 });
  }
}
