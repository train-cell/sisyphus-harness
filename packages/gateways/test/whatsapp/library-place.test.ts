/**
 * The WhatsApp library has one place: `$APP_HOME/gateways/whatsapp/library/node_modules/baileys`, with its folder of mode 0700 and nothing
 * linked on the way (plan §13). A test puts the stand-in there, as the owner puts the library there by hand.
 */
import { chmodSync, mkdirSync, rmSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  installCommandOf,
  libraryDirOf,
  libraryEntryOf,
  libraryFolderOf,
  loadSocketLibrary,
  packageVersionAt,
  SOCKET_LIBRARY,
  SOCKET_VERSION,
} from "../../src/whatsapp/loader.ts";
import { pairingNextOf } from "../../src/whatsapp/setup.ts";
import { openHome, type TestHome } from "../support/kernel.ts";
import { installStandIn, STANDIN_VERSION } from "../support/standin-library.ts";
import { setWhatsApp } from "./support.ts";

const SERVER = "http://127.0.0.1:9";

/** The code of the error that a refused call throws, or undefined when it did not throw. */
async function refusalOf(call: () => Promise<unknown>): Promise<unknown> {
  return call().then(
    () => undefined,
    (error: unknown) => error,
  );
}

describe("the one place of the library", () => {
  let home: TestHome;
  beforeEach(async () => {
    home = await openHome();
    await setWhatsApp(home.owner, true);
  });
  afterEach(async () => {
    await home.close();
  });

  it("the library in its place is loaded from there, and its entry and version are read from that place", async () => {
    installStandIn(home.home, SERVER);
    const library = (await loadSocketLibrary(home.system, home.home)) as { default: unknown };
    expect(typeof library.default).toBe("function");
    expect(libraryEntryOf(home.home)).toBe(join(libraryDirOf(home.home), "index.mjs"));
    expect(packageVersionAt(libraryEntryOf(home.home) ?? "")).toBe(STANDIN_VERSION);
  });

  it("with nothing installed, there is no entry, and the owner is told the place and the command", async () => {
    expect(libraryEntryOf(home.home)).toBeNull();
    const failure = await refusalOf(() => loadSocketLibrary(home.system, home.home));
    expect(failure).toMatchObject({ code: "ERR_WHATSAPP_NOT_INSTALLED" });
    const message = (failure as Error).message;
    expect(message).toContain(libraryFolderOf(home.home));
    expect(message).toContain("by hand");
    expect(message).toContain(`${SOCKET_LIBRARY}@${SOCKET_VERSION}`);
    expect(message).toContain("--ignore-scripts");
  });

  it("the install command makes the folder with mode 0700 and installs the version that was read, without scripts", () => {
    const folder = libraryFolderOf(home.home);
    expect(installCommandOf(home.home)).toBe(
      `mkdir -m 700 -p '${folder}' && npm install --prefix '${folder}' --ignore-scripts baileys@7.3.0`,
    );
    expect(SOCKET_VERSION).toBe("7.3.0");
  });

  it("setup says the install command in its sentence when the library is missing, and starts nothing", () => {
    const next = pairingNextOf(
      {
        person: true,
        json: false,
        switchOn: true,
        libraryThere: false,
        libraryCommand: installCommandOf(home.home),
        sessionThere: false,
        switchCommand: "flags set",
      },
      "en",
    );
    expect(next).toMatchObject({ kind: "sentence" });
    expect((next as { text: string }).text).toContain(installCommandOf(home.home));
  });

  it("a library folder that is not mode 0700 is refused, in one sentence that names the folder", async () => {
    installStandIn(home.home, SERVER);
    chmodSync(libraryFolderOf(home.home), 0o755);
    const failure = await refusalOf(() => loadSocketLibrary(home.system, home.home));
    expect(failure).toMatchObject({ code: "ERR_WHATSAPP_LIBRARY_PLACE" });
    expect((failure as Error).message).toContain(libraryFolderOf(home.home));
    expect((failure as Error).message).toContain("0700");
  });

  it("a link on the way to the library is refused, and nothing is read through it", async () => {
    const elsewhere = join(home.home, "elsewhere");
    installStandIn(elsewhere, SERVER);
    rmSync(join(home.home, "gateways"), { recursive: true, force: true });
    mkdirSync(join(home.home, "gateways", "whatsapp"), { recursive: true, mode: 0o700 });
    symlinkSync(join(elsewhere, "gateways", "whatsapp", "library"), libraryFolderOf(home.home));
    const failure = await refusalOf(() => loadSocketLibrary(home.system, home.home));
    expect(failure).toMatchObject({ code: "ERR_WHATSAPP_LIBRARY_PLACE" });
    expect((failure as Error).message).toContain("link");
  });
});
