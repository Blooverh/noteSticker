import { describe, expect, it } from "vitest";
import { formatVaultDisplayPath, normalizeVaultFolderName } from "./vaultPath";

describe("formatVaultDisplayPath", () => {
  it("shows only parent + current for a deep Windows path", () => {
    expect(formatVaultDisplayPath("C:\\Users\\user\\Documents\\NoteSticker")).toBe(
      "Documents\\NoteSticker",
    );
  });

  it("ignores a trailing backslash on a Windows path", () => {
    expect(formatVaultDisplayPath("C:\\Users\\user\\Documents\\NoteSticker\\")).toBe(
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
    expect(formatVaultDisplayPath("C:\\Users/user\\Documents/NoteSticker")).toBe(
      "Documents\\NoteSticker",
    );
    expect(formatVaultDisplayPath("C:/Users/user/Documents/NoteSticker")).toBe(
      "Documents/NoteSticker",
    );
  });
});

describe("normalizeVaultFolderName", () => {
  it("accepts ordinary folder names", () => {
    expect(normalizeVaultFolderName("NoteSticker")).toBe("NoteSticker");
    expect(normalizeVaultFolderName("My Vault")).toBe("My Vault");
    expect(normalizeVaultFolderName("vault_2026-notes")).toBe("vault_2026-notes");
  });

  it("accepts Unicode folder names and interior spaces", () => {
    expect(normalizeVaultFolderName("笔记库")).toBe("笔记库");
    expect(normalizeVaultFolderName("café notes")).toBe("café notes");
    expect(normalizeVaultFolderName("emoji 📔 vault")).toBe("emoji 📔 vault");
  });

  it("trims surrounding whitespace and returns the trimmed name", () => {
    expect(normalizeVaultFolderName("  My Vault  ")).toBe("My Vault");
    expect(normalizeVaultFolderName("\tNoteSticker\n")).toBe("NoteSticker");
  });

  it("accepts a 100-character name and rejects 101 characters", () => {
    expect(normalizeVaultFolderName("a".repeat(100))).toBe("a".repeat(100));
    expect(normalizeVaultFolderName("a".repeat(101))).toBeNull();
  });

  it("rejects empty and whitespace-only input", () => {
    expect(normalizeVaultFolderName("")).toBeNull();
    expect(normalizeVaultFolderName("   ")).toBeNull();
    expect(normalizeVaultFolderName("\t\n")).toBeNull();
  });

  it("rejects . and ..", () => {
    expect(normalizeVaultFolderName(".")).toBeNull();
    expect(normalizeVaultFolderName("..")).toBeNull();
  });

  it("rejects path separators", () => {
    expect(normalizeVaultFolderName("a/b")).toBeNull();
    expect(normalizeVaultFolderName("a\\b")).toBeNull();
    expect(normalizeVaultFolderName("/")).toBeNull();
    expect(normalizeVaultFolderName("\\")).toBeNull();
  });

  it("rejects NUL and other control characters", () => {
    expect(normalizeVaultFolderName("a\u0000b")).toBeNull();
    expect(normalizeVaultFolderName("a\nb")).toBeNull();
    expect(normalizeVaultFolderName("a\tb")).toBeNull();
    expect(normalizeVaultFolderName("a\u001fb")).toBeNull();
    expect(normalizeVaultFolderName("a\u007fb")).toBeNull();
    expect(normalizeVaultFolderName("a\u0085b")).toBeNull();
  });

  it("rejects Windows-reserved characters", () => {
    for (const char of ["<", ">", ":", '"', "|", "?", "*"]) {
      expect(normalizeVaultFolderName(`vault${char}name`)).toBeNull();
    }
  });

  it("rejects names with a trailing dot", () => {
    expect(normalizeVaultFolderName("vault.")).toBeNull();
    expect(normalizeVaultFolderName("vault..")).toBeNull();
    expect(normalizeVaultFolderName("  vault.  ")).toBeNull();
  });

  it("allows leading dots and interior dots", () => {
    expect(normalizeVaultFolderName(".notes")).toBe(".notes");
    expect(normalizeVaultFolderName("my.vault")).toBe("my.vault");
  });
});
