/** How a folder is shown in a report (plan §15 support bundle): below the home folder with `~/`, any other folder as "a folder outside of the home". */
import { describe, expect, it } from "vitest";
import { folderShown } from "../src/output.ts";

const OUTSIDE = "a folder outside of the home";

describe("the path of a folder in a report", () => {
  it("is ~/ and the rest of its path below the home folder, and ~/… when it is elided", () => {
    const folder = "/Users/alice/Library/Application Support/Claude";
    expect(folderShown(folder, "/Users/alice", "whole")).toBe(
      "~/Library/Application Support/Claude",
    );
    expect(folderShown(folder, "/Users/alice", "elided")).toBe("~/…");
  });

  it("is ~ for the home folder itself", () => {
    expect(folderShown("/Users/alice", "/Users/alice", "whole")).toBe("~");
  });

  it("is said to be outside of the home for any other folder, also one whose name begins the same way", () => {
    expect(folderShown("/Volumes/Δεδομένα/app", "/Users/alice", "whole")).toBe(OUTSIDE);
    expect(folderShown("/Users/alice/../alice-work/app", "/Users/alice", "whole")).toBe(OUTSIDE);
    expect(folderShown("/Users/alice/../bob/app", "/Users/alice", "whole")).toBe(OUTSIDE);
  });

  it("is outside of the home when there is no home to compare with, or when the folder is not absolute", () => {
    expect(folderShown("/Users/alice/app", undefined, "whole")).toBe(OUTSIDE);
    expect(folderShown("app", "/Users/alice", "whole")).toBe(OUTSIDE);
  });
});
