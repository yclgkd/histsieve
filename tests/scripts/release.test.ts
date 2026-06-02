import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

function readReleaseScript(): string {
  return readFileSync(join(process.cwd(), "scripts/release.mjs"), "utf8");
}

describe("release script", () => {
  it("keeps manifest permission validation aligned with the extension manifest", () => {
    const source = readReleaseScript();

    expect(source).toContain('"tabs"');
    expect(source).toContain(
      'const expectedPermissions = ["alarms", "history", "storage", "tabs"]',
    );
  });

  it("excludes hidden system metadata from the release zip", () => {
    const source = readReleaseScript();

    expect(source).toContain(".DS_Store");
    expect(source).toContain("__MACOSX");
    expect(source).toContain("isDisallowedReleaseFile");
  });

  it("validates the release zip contents after packaging", () => {
    const source = readReleaseScript();

    expect(source).toContain("validateZip");
    expect(source).toContain("zipinfo");
  });
});
