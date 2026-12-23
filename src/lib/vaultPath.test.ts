import { describe, expect, it } from "vitest";
import { formatVaultDisplayPath } from "./vaultPath";

describe("formatVaultDisplayPath", () => {
  it("shows only parent + current for a deep Windows path", () => {
    expect(formatVaultDisplayPath("C:\\Users\\diogo\\Documents\\NoteSticker")).toBe(
      "Documents\\NoteSticker",
    );
  });

  it("ignores a trailing backslash on a Windows path", () => {
    expect(formatVaultDisplayPath("C:\\Users\\diogo\\Documents\\NoteSticker\\")).toBe(
      "Documents\\NoteSticker",
    );
  });

  it("keeps the drive segment for a drive-root child (`C:\\NoteSticker`)", () => {
    expect(formatVaultDisplayPath("C:\\NoteSticker")).toBe("C:\\NoteSticker");
  });

  it("shows only parent + current for a deep POSIX path", () => {
    expect(formatVaultDisplayPath("/home/user/vault")).toBe("user/vault");
  });

  it("ignores a trailing slash on a POSIX path", () => {
    expect(formatVaultDisplayPath("/home/user/vault/")).toBe("user/vault");
  });

  it("leaves an exactly-two-segments relative path unchanged", () => {
    expect(formatVaultDisplayPath("notes/vault")).toBe("notes/vault");
  });

  it("leaves a single-segment relative path unchanged", () => {
    expect(formatVaultDisplayPath("myvault")).toBe("myvault");
  });

  it("returns a Windows drive root itself", () => {
    expect(formatVaultDisplayPath("C:\\")).toBe("C:\\");
  });

  it("returns a POSIX root itself", () => {
    expect(formatVaultDisplayPath("/")).toBe("/");
  });

  it("returns empty string for empty input", () => {
    expect(formatVaultDisplayPath("")).toBe("");
  });

  it("returns empty string for whitespace-only input", () => {
    expect(formatVaultDisplayPath("   ")).toBe("");
  });

  it("picks the separator style from the input for mixed separators", () => {
    // Contains a backslash, so the join uses `\` even though one
    // separator in the input was `/`; segment text is unchanged.
    expect(formatVaultDisplayPath("C:\\Users/diogo\\Documents/NoteSticker")).toBe(
      "Documents\\NoteSticker",
    );
    expect(formatVaultDisplayPath("C:/Users/diogo/Documents/NoteSticker")).toBe(
      "Documents/NoteSticker",
    );
  });
});
