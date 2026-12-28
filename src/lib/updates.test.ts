import { describe, expect, it } from "vitest";
import {
  downloadProgressText,
  formatUpdateAvailableText,
  formatUpdateNotificationMessage,
  formatUpToDateText,
  shouldShowUpdateNotification,
} from "./updates";

describe("downloadProgressText", () => {
  it("reports a percentage for a known total (partial)", () => {
    expect(downloadProgressText(42, 100)).toBe("Downloading… 42%");
    expect(downloadProgressText(1, 4)).toBe("Downloading… 25%");
    expect(downloadProgressText(50, 200)).toBe("Downloading… 25%");
  });

  it("reports 100% when the download is complete", () => {
    expect(downloadProgressText(100, 100)).toBe("Downloading… 100%");
    expect(downloadProgressText(200, 200)).toBe("Downloading… 100%");
  });

  it("clamps over-100% progress to 100%", () => {
    expect(downloadProgressText(150, 100)).toBe("Downloading… 100%");
    expect(downloadProgressText(1000, 100)).toBe("Downloading… 100%");
  });

  it("falls back to a bare message when the total is unknown", () => {
    expect(downloadProgressText(42, null)).toBe("Downloading…");
    expect(downloadProgressText(42, undefined)).toBe("Downloading…");
  });

  it("falls back to a bare message when the total is zero", () => {
    expect(downloadProgressText(42, 0)).toBe("Downloading…");
    expect(downloadProgressText(0, 0)).toBe("Downloading…");
  });

  it("reports 0% for zero bytes downloaded against a known total", () => {
    expect(downloadProgressText(0, 100)).toBe("Downloading… 0%");
    expect(downloadProgressText(0, null)).toBe("Downloading…");
  });

  it("clamps negative progress to 0%", () => {
    expect(downloadProgressText(-10, 100)).toBe("Downloading… 0%");
  });
});

describe("formatUpToDateText", () => {
  it("includes the current version when known", () => {
    expect(formatUpToDateText("0.1.0")).toBe("You're up to date. (version 0.1.0)");
  });

  it("omits the version when unknown or blank", () => {
    expect(formatUpToDateText(null)).toBe("You're up to date.");
    expect(formatUpToDateText(undefined)).toBe("You're up to date.");
    expect(formatUpToDateText("  ")).toBe("You're up to date.");
  });
});

describe("formatUpdateAvailableText", () => {
  it("shows the available and current versions when both are known", () => {
    expect(
      formatUpdateAvailableText({ version: "0.2.0", currentVersion: "0.1.0" }),
    ).toBe("Update available: 0.2.0 (current: 0.1.0)");
  });

  it("shows only the available version when the current one is unknown", () => {
    expect(formatUpdateAvailableText({ version: "0.2.0" })).toBe(
      "Update available: 0.2.0",
    );
    expect(
      formatUpdateAvailableText({ version: "0.2.0", currentVersion: null }),
    ).toBe("Update available: 0.2.0");
    expect(
      formatUpdateAvailableText({ version: "0.2.0", currentVersion: "  " }),
    ).toBe("Update available: 0.2.0");
  });
});

describe("formatUpdateNotificationMessage", () => {
  it("names both the available and current versions when known", () => {
    expect(
      formatUpdateNotificationMessage({ version: "0.2.0", currentVersion: "0.1.0" }),
    ).toBe("Version 0.2.0 is available to download. You're on version 0.1.0.");
  });

  it("names only the available version when the current one is unknown", () => {
    expect(formatUpdateNotificationMessage({ version: "0.2.0" })).toBe(
      "Version 0.2.0 is available to download.",
    );
    expect(
      formatUpdateNotificationMessage({ version: " 0.2.0 ", currentVersion: "  " }),
    ).toBe("Version 0.2.0 is available to download.");
  });

  it("falls back to a generic message without an available version", () => {
    expect(formatUpdateNotificationMessage({ currentVersion: "0.1.0" })).toBe(
      "A new version is available to download. You're on version 0.1.0.",
    );
    expect(formatUpdateNotificationMessage({})).toBe(
      "A new version is available to download.",
    );
    expect(
      formatUpdateNotificationMessage({ version: null, currentVersion: undefined }),
    ).toBe("A new version is available to download.");
  });
});

describe("shouldShowUpdateNotification", () => {
  const base = {
    hasPendingUpdate: true,
    announcedByStartup: true,
    dismissed: false,
  };

  it("shows only for a pending update announced by the startup check", () => {
    expect(shouldShowUpdateNotification(base)).toBe(true);
  });

  it("hides when no update is pending", () => {
    expect(shouldShowUpdateNotification({ ...base, hasPendingUpdate: false })).toBe(
      false,
    );
  });

  it("never shows for manual-check updates (not announced by startup)", () => {
    expect(shouldShowUpdateNotification({ ...base, announcedByStartup: false })).toBe(
      false,
    );
  });

  it("stays hidden after dismissal for the rest of the session", () => {
    expect(shouldShowUpdateNotification({ ...base, dismissed: true })).toBe(false);
  });
});
