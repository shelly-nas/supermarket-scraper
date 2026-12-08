import { describe, expect, it } from "vitest";
import { appVersion, schedulerEnabled } from "../utils/AppVersion";

describe("appVersion", () => {
  it("reports the release and shortens a commit", () => {
    expect(appVersion("1.2.0", "1.0.0")).toBe("1.2.0");
    expect(appVersion("1.1.0+abc1234", "1.0.0")).toBe("1.1.0+abc1234");
    expect(appVersion("f1c5b4e0123456789abcdef0123456789abcdef0", "1.0.0")).toBe("f1c5b4e");
  });

  it("falls back to package.json without APP_VERSION", () => {
    expect(appVersion(undefined, "1.0.0")).toBe("1.0.0");
    expect(appVersion("  ", "1.0.0")).toBe("1.0.0");
  });
});

describe("schedulerEnabled", () => {
  it("is on unless switched off explicitly", () => {
    expect(schedulerEnabled(undefined)).toBe(true);
    expect(schedulerEnabled("true")).toBe(true);
    expect(schedulerEnabled("false")).toBe(false);
  });
});
