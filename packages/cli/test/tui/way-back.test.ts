/** The line that says how to go on with a conversation: its name when it can be typed, else its ID (M1.9 f-terminal §4). */
import { describe, expect, it } from "vitest";
import { wayBack } from "../../src/tui/session.ts";

const ID = "7f3a9c2e-1b4d-4e8a-9f0c-2d6b8a1e5c70";

describe("the way back to a conversation", () => {
  it("names the conversation with its name, and with its ID when it has none", () => {
    expect(wayBack("Σχέδιο", ID)).toBe("Σχέδιο");
    expect(wayBack(undefined, ID)).toBe(ID);
  });

  it("puts a name with a blank in quotes, so that the line can be typed as it stands", () => {
    expect(wayBack("Το σχέδιο", ID)).toBe('"Το σχέδιο"');
  });

  it("takes the ID for a name with a sign that cannot be typed plainly, such as quotes or a dollar", () => {
    for (const name of ['a"b', "a$b", "a;rm", "a`b`", "a\u0007b"])
      expect(wayBack(name, ID)).toBe(ID);
  });
});
