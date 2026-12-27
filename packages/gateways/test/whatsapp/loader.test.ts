/** The WhatsApp library is loaded only after the owner has switched the channel on, and a missing library is said plainly (plan §13). */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  libraryFolderOf,
  loadSocketLibrary,
  SOCKET_LIBRARY,
  WHATSAPP_FLAG,
} from "../../src/whatsapp/loader.ts";
import { openHome, type TestHome } from "../support/kernel.ts";
import { setWhatsApp } from "./support.ts";

describe("loader", () => {
  let home: TestHome;
  beforeEach(async () => {
    home = await openHome();
  });
  afterEach(async () => {
    await home.close();
  });

  it("with the switch off nothing is loaded", async () => {
    await expect(loadSocketLibrary(home.system, home.home)).rejects.toMatchObject({
      code: "ERR_WHATSAPP_OFF",
    });
  });

  it("with the switch on and no library installed, the owner is told what to install", async () => {
    await setWhatsApp(home.owner, true);
    const failure = await loadSocketLibrary(home.system, home.home).then(
      () => undefined,
      (error: unknown) => error,
    );
    expect(failure).toMatchObject({ code: "ERR_WHATSAPP_NOT_INSTALLED" });
    expect((failure as Error).message).toContain(SOCKET_LIBRARY);
    expect((failure as Error).message).toContain(libraryFolderOf(home.home));
    expect((failure as Error).message).toContain("by hand");
  });

  it("the switch is a flag of the kernel with its own name, off in a fresh home", async () => {
    expect(WHATSAPP_FLAG).toEqual({ flag_id: "gateway.whatsapp" });
    await setWhatsApp(home.owner, false);
    await expect(loadSocketLibrary(home.system, home.home)).rejects.toMatchObject({
      code: "ERR_WHATSAPP_OFF",
    });
  });
});
