/** The gateway mode is the mock one, and every other value is refused (plan §13). */
import { describe, expect, it } from "vitest";
import { gatewayModeOf } from "../../src/core/mode.ts";

describe("gatewayModeOf", () => {
  it("is the mock mode when nothing is set, and when it is set to mock", () => {
    expect(gatewayModeOf({})).toBe("mock");
    expect(gatewayModeOf({ APP_GATEWAY_MODE: "mock" })).toBe("mock");
    expect(gatewayModeOf({ APP_GATEWAY_MODE: "" })).toBe("mock");
  });

  it("is the library mode when it is set, and when nothing is set but a session is paired here", () => {
    expect(gatewayModeOf({ APP_GATEWAY_MODE: "library" })).toBe("library");
    expect(gatewayModeOf({}, true)).toBe("library");
    expect(gatewayModeOf({ APP_GATEWAY_MODE: "" }, true)).toBe("library");
    // A session never overrides the mode that is set: mock stays mock.
    expect(gatewayModeOf({ APP_GATEWAY_MODE: "mock" }, true)).toBe("mock");
  });

  it("refuses a real channel in Greek, English and mixed text", () => {
    expect(() => gatewayModeOf({ APP_GATEWAY_MODE: "live" })).toThrow(/ERR_GATEWAY_MODE/);
    expect(() => gatewayModeOf({ APP_GATEWAY_MODE: "πραγματικό whatsapp" })).toThrow(
      /ERR_GATEWAY_MODE/,
    );
    expect(() => gatewayModeOf({ APP_GATEWAY_MODE: "MOCK" })).toThrow(/ERR_GATEWAY_MODE/);
  });
});
