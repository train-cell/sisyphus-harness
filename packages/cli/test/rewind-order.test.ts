/** The order of the runs of a session in a rewind: the kernel lists them newest first, with its own tie-break; the time of a run is text
 * that drops its zeros ("07Z" and "07.5Z"), so the text of two times does not compare in the order of the times. */
import { describe, expect, it } from "vitest";
import { byCreation } from "../src/commands/rewind.ts";

describe("the order of the runs of a session", () => {
  it("is the kernel's order turned round, and a time without its fraction is not read as the later one", () => {
    // as run.list gives them: the newer run first. "07.5Z" is half a second after "07Z".
    const newer = { run_id: "run-b", created_at: "2026-12-25T10:00:07.5Z" };
    const older = { run_id: "run-a", created_at: "2026-12-25T10:00:07Z" };
    expect(byCreation([newer, older]).map((run) => run.run_id)).toEqual(["run-a", "run-b"]);
  });
});
