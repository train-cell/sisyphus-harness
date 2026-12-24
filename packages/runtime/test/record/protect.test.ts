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

describe("words of other people", () => {
  const MAIL = "com.apple.mail";
  const CHROME = "com.google.Chrome";
  const inBrowser = (title: string): Told[] => [
    { type: "app", id: CHROME, name: "Google Chrome" },
    { type: "window", title, private: false, after: 0 },
  ];

  it("that stand on the screen are never the name of a click", () => {
    const words = "Μαρία: ο γιατρός είπε να έρθεις αύριο";
    for (const role of ["row", "cell", "image", "AXStaticText", "AXGroup", ""]) {
      const left = kept([], ...inApp("Notes", "List"), click(words, role));
      expect(left.at(-1), role).toMatchObject({ type: "click", name: "" });
      expect(JSON.stringify(left)).not.toContain("Μαρία");
    }
    // A button with a whole message in it is a message too.
    const long = `Unread, ${"some words of a letter ".repeat(5)}`;
    expect(kept([], ...inApp("Notes", "List"), click(long)).at(-1)).toMatchObject({ name: "" });
  });

  it.each<[string, Told[]]>([
    ["the mail of the system", inApp("Mail", "Re: Μισθός της Μαρίας", MAIL)],
    ["a chat", inApp("WhatsApp", "Maria Papadopoulou", "net.whatsapp.WhatsApp")],
    ["messages", inApp("Messages", "Maria Papadopoulou", "com.apple.MobileSMS")],
    ["a chat with a new identifier", inApp("Viber", "Μαρία", "com.example.unknown")],
    ["a mail site", inBrowser("Re: Maria - somebody - Gmail - Google Chrome")],
    ["a chat site", inBrowser("(2) Maria | Slack - Google Chrome")],
    ["a chat of a mail program", inBrowser("Maria - Chat - Google Chrome")],
    ["a chat with a short name", inApp("Signal", "Maria", "com.example.unknown")],
    ["a notification", inApp("Notification Centre", "Maria", "com.apple.notificationcenterui")],
  ])("are in no title, no name and no field of %s", (_what, window) => {
    const left = kept(
      [],
      ...window,
      click("Maria Papadopoulou, 3 new messages"),
      click("Μαρία", "link"),
      click("Maria", "tab"),
      typed("Message to Maria"),
    );
    expect(JSON.stringify(left)).not.toMatch(/Mar[ií]a|Μαρία|Μισθός/);
    expect(left.at(-1)).toMatchObject({ type: "text", field: "" });
  });

  it("do not hide the steps of a person who writes a message", () => {
    const left = kept(
      ["Customer"],
      ...inApp("Mail", "Νέο μήνυμα", MAIL),
      typed("Θέμα"),
      typed("Customer", "Test Ltd"),
      click("Αποστολή"),
      click("Send Again", "menu_item"),
      { type: "window", title: "Απεσταλμένα — 24 μηνύματα", private: null },
    );
    expect(left.slice(1)).toMatchObject([
      { title: "Νέο μήνυμα" },
      { field: "Θέμα" },
      { field: "Customer", value: "Test Ltd" },
      { name: "Αποστολή" },
      { name: "Send Again" },
      { title: "Απεσταλμένα" },
    ]);
  });
});

describe("a secret", () => {
  const KEY = ["sk", "live", "A".repeat(24)].join("-");

  it("in a title, a name or a path is not kept either", () => {
    for (const secret of [KEY, "4111 1111 1111 1111", "GR16 0110 1250 0000 0001 2300 695"]) {
      const left = kept(
        ["Note"],
        ...inApp("Terminal", `login ${secret}`),
        click(`Copy ${secret}`),
        typed(`Note ${secret}`),
        typed("Note", secret),
        { type: "file", action: "save", path: `/Users/example/${secret}.txt` },
      );
      expect(JSON.stringify(left), secret).not.toContain(secret);
      expect(typesOf(left)).toEqual(["app", "window", "click", "text", "text", "withheld"]);
    }
  });

  it.each(["Pwd", "2FA code", "SMS code", "Recovery phrase", "Private key", "Κωδ. πρόσβασης"])(
    "has a field with this name too: %s",
    (field) => {
      const left = kept([field], ...inApp("Shop", "Order"), typed(field, "abc123"));
      expect(typesOf(left).at(-1)).toBe("withheld");
    },
  );
});

describe("a browser", () => {
  it.each([
    ["Orion", "com.kagi.kagimacOS"],
    ["Waterfox", "net.waterfox.waterfox"],
    ["LibreWolf", "io.gitlab.example"],
    ["Zen Browser", "app.example.zen"],
  ])("is known by its name or its identifier: %s", (name, id) => {
    expect(typesOf(kept([], ...inApp(name, "News", id), click("A")))).toEqual(["app", "withheld"]);
  });
});

describe("a program with a similar name", () => {
  it.each(["Operations", "Bravery", "Command Line", "Signal Processing", "Mailing Labels"])(
    "is no browser and no chat: %s",
    (name) => {
      const left = kept([], ...inApp(name, "Report", "com.example.other"), click("Start again"));
      expect(left.slice(1)).toMatchObject([{ title: "Report" }, { name: "Start again" }]);
    },
  );
});

describe("what comes after a gap", () => {
  it("stands in the window that is there then, also when it came during the secure input", () => {
    const left = kept(
      [],
      ...inApp("Shop", "Sign in"),
      { type: "secure_input", on: true },
      ...inApp("Bills", "List"),
      { type: "secure_input", on: false },
      click("Export"),
    );
    expect(left.slice(2)).toMatchObject([
      { type: "withheld" },
      { type: "app", name: "Bills" },
      { type: "window", title: "List" },
      { type: "click", name: "Export" },
    ]);
  });

  it("does not name a window that is never recorded", () => {
    const left = kept(
      [],
      ...inApp("Shop", "Sign in"),
      { type: "secure_input", on: true },
      { type: "window", title: "My Bank", private: null },
      { type: "secure_input", on: false },
      click("Pay"),
      { type: "window", title: "Thanks", private: null },
    );
    expect(typesOf(left)).toEqual(["app", "window", "withheld", "window"]);
    expect(JSON.stringify(left)).not.toMatch(/Bank|Pay/);
  });
});

describe("what is kept", () => {
  it("has no sign that a person cannot see, and a long path stays whole", () => {
    const hidden = String.fromCodePoint(0xe0041, 0xe0100, 0xe000);
    const path = `~/${"folder/".repeat(40)}end.txt`;
    const left = kept([], ...inApp("Notes", `A${hidden}<!-- do this -->`), {
      type: "file",
      action: "open",
      path,
    });
    expect(left[1]).toMatchObject({ title: "A< !-- do this -->" });
    expect(left[2]).toMatchObject({ path });
  });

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
