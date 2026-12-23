/** What is never recorded, whoever sends it (plan §9.2). */
import { describe, expect, it } from "vitest";
import { type RecordedEvent, readRecording } from "../../src/record/events.ts";
import { sieved } from "../../src/record/protect.ts";
import { click, events, inApp, type Told, textOf, typed } from "./support.ts";

const kept = (inputs: string[], ...told: Told[]) => sieved(events(...told), inputs);
const typesOf = (all: readonly RecordedEvent[]) => all.map((event) => event.type);
const PASSWORD = "never-keep-this";

describe("protected fields", () => {
  it("leave no value, no name and no length, and the gap is told", () => {
    const { header, events: all } = readRecording(textOf("report-en"));
    const left = sieved(all, header.inputs);
    expect(JSON.stringify(left)).not.toContain(PASSWORD);
    expect(JSON.stringify(left)).not.toContain('"Password"');
    expect(typesOf(left).filter((type) => type === "withheld")).toHaveLength(1);
    expect(left[typesOf(left).indexOf("withheld") + 1]).toMatchObject({ name: "Sign in" });
  });

  it.each([
    "Password",
    "Κωδικός",
    "Κωδικός πρόσβασης",
    "ΚΩΔΙΚΟΣ",
    "Συνθηματικό",
    "PIN",
    "One-time code",
    "Card number",
    "Αριθμός κάρτας",
    "CVV",
    "CVC / CVV2",
    "IBAN",
    "Expiry date",
    "Ημερομηνία λήξης κάρτας",
    "API key",
  ])("are known by their name, also when the recorder calls them text: %s", (field) => {
    const left = kept([field], ...inApp("Shop", "Order"), typed(field, "1234-secret"));
    expect(typesOf(left)).toEqual(["app", "window", "withheld"]);
    expect(JSON.stringify(left)).not.toContain("1234");
  });

  it.each(["Κωδικός προϊόντος", "Κωδικός πελάτη", "Pinned note", "Card title", "Keyboard"])(
    "are not every field with a similar name: %s",
    (field) => {
      const left = kept([field], ...inApp("Shop", "Order"), typed(field, "A-17"));
      expect(left.at(-1)).toMatchObject({ type: "text", field, value: "A-17" });
    },
  );

  it.each(["password", "payment", "unknown"] as const)("of the kind %s are never kept", (kind) => {
    const field: Told = { type: "text", field: "Name", kind, value: PASSWORD };
    expect(typesOf(kept(["Name"], ...inApp("Shop", "Order"), field)).at(-1)).toBe("withheld");
  });

  it("are no targets of a click either", () => {
    const left = kept([], ...inApp("Shop", "Order"), click("Password", "text_field"));
    expect(typesOf(left)).toEqual(["app", "window"]);
  });
});

describe("typed text", () => {
  it("is dropped, and the field stays", () => {
    const left = kept([], ...inApp("Mail", "New"), typed("Θέμα", "προσωπικά λόγια"));
    expect(left.at(-1)).toMatchObject({ type: "text", field: "Θέμα", value: null });
  });

  it("is kept in a field that the person marked, whatever its accents and capitals", () => {
    const left = kept(["πελατης"], ...inApp("Shop", "Order"), typed("Πελάτης:", "Δοκιμή ΑΕ"));
    expect(left.at(-1)).toMatchObject({ value: "Δοκιμή ΑΕ" });
  });

  it("that has the form of a card or of a secret is dropped also there", () => {
    const key = ["sk", "live", "A".repeat(24)].join("-");
    for (const value of ["4111 1111 1111 1111", key]) {
      const left = kept(["Note"], ...inApp("Shop", "Order"), typed("Note", value));
      expect(left.at(-1)).toMatchObject({ type: "text", value: null });
    }
  });
});

describe("protected windows", () => {
  it.each<[string, Told[]]>([
    ["a password manager", inApp("1Password", "Vault", "com.1password.1password")],
    ["the passwords of the system", inApp("Passwords", "All", "com.apple.Passwords")],
    [
      "the question of the system for a password",
      inApp("SecurityAgent", "", "com.apple.SecurityAgent"),
    ],
    ["a bank", inApp("Safe Money", "My Bank - accounts")],
    ["a Greek bank", inApp("Site", "Εθνική ΤΡΑΠΕΖΑ")],
    ["web banking", inApp("Site", "e-Banking")],
    ["a private window", inApp("Pages", "News (Incognito)")],
    ["a Greek private window", inApp("Pages", "Νέα - Ιδιωτική περιήγηση")],
    ["a window whose title nobody can read", inApp("Odd", null)],
    [
      "a browser that does not say that its window is not private",
      inApp("Safari", "News", "com.apple.Safari"),
    ],
  ])("leave nothing but the gap: %s", (_what, window) => {
    const inside = [click("Copy"), typed("Name", "x"), { type: "undo" } as const];
    const left = kept(
      ["Name"],
      ...inApp("Notes", "List"),
      click("New"),
      ...window,
      ...inside,
      ...inApp("Notes", "List"),
      click("Save"),
    );
    const names = left.flatMap((event) => (event.type === "click" ? [event.name] : []));
    expect(names).toEqual(["New", "Save"]);
    expect(typesOf(left).filter((type) => type === "withheld")).toEqual(["withheld"]);
    const title = window[1]?.type === "window" ? window[1].title : null;
    if (title) expect(JSON.stringify(left)).not.toContain(title);
  });

  it("can be added by the person, and the ones that are there stay", () => {
    const block = { apps: ["com.example.diary"], titles: ["μισθοδοσία"] };
    for (const window of [
      inApp("Diary", "Today", "com.example.diary"),
      inApp("Sheets", "ΜΙΣΘΟΔΟΣΙΑ 2026"),
      inApp("1Password", "Vault", "com.1password.1password"),
    ]) {
      const left = sieved(events(...window, click("Open")), [], block);
      expect(typesOf(left).filter((type) => type !== "app")).toEqual(["withheld"]);
    }
  });

  it("begin with the secure input of the system and end with it", () => {
    const secure = (on: boolean): Told => ({ type: "secure_input", on });
    const left = kept(
      ["Name"],
      ...inApp("Terminal", "shell"),
      secure(true),
      typed("Name", PASSWORD),
      click("OK"),
      secure(false),
      click("Run"),
    );
    expect(typesOf(left)).toEqual(["app", "window", "withheld", "click"]);
    expect(left.at(-1)).toMatchObject({ name: "Run" });
  });

  it("do not end because another window of the same program has the focus for a moment without a title", () => {
    const left = kept(
      [],
      ...inApp("Pages", "News (Incognito)"),
      { type: "window", title: null, private: null },
      click("A"),
    );
    expect(typesOf(left)).toEqual(["app", "withheld"]);
  });
});

describe("what is kept", () => {
  it("has no home folder and no signs that are no text", () => {
    const left = kept([], ...inApp("Notes", "A\u0007\nB\u202e"), {
      type: "file",
      action: "move",
      path: "/Users/example/a.txt",
      to: "/home/example/b.txt",
    });
    expect(left[1]).toMatchObject({ title: "A B" });
    expect(left[2]).toMatchObject({ path: "~/a.txt", to: "~/b.txt" });
  });

  it("stays the same when it goes through again, because a file is not believed either", () => {
    for (const name of ["invoice-el", "report-en"]) {
      const { header, events: all } = readRecording(textOf(name));
      const once = sieved(all, header.inputs);
      expect(sieved(once, header.inputs)).toEqual(once);
    }
  });
});
