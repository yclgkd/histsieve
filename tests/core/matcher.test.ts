import { describe, expect, it } from "vitest";
import { matchesAnyKeyword, normalizeKeywordValue } from "@/core/matcher";
import type { Keyword } from "@/core/types";

const kw = (value: string, enabled = true, id = value): Keyword => ({
  id,
  value,
  enabled,
});

describe("normalizeKeywordValue", () => {
  it("trims whitespace", () => {
    expect(normalizeKeywordValue("  foo  ")).toBe("foo");
  });

  it("lowercases", () => {
    expect(normalizeKeywordValue("FooBar")).toBe("foobar");
  });

  it("returns empty for whitespace-only", () => {
    expect(normalizeKeywordValue("   ")).toBe("");
  });
});

describe("matchesAnyKeyword", () => {
  it("returns false on empty keyword list", () => {
    expect(matchesAnyKeyword("https://x.com", "X", [])).toBe(false);
  });

  it("matches case-insensitively against url", () => {
    expect(matchesAnyKeyword("https://YouTube.com/watch", "v", [kw("youtube")])).toBe(true);
  });

  it("matches case-insensitively against title", () => {
    expect(matchesAnyKeyword("https://x.com", "Funny Cats Video", [kw("cats")])).toBe(true);
  });

  it("substring match (contains)", () => {
    expect(matchesAnyKeyword("https://news.example.com/article", "", [kw("example.com")])).toBe(
      true,
    );
  });

  it("returns false when nothing matches", () => {
    expect(matchesAnyKeyword("https://github.com", "Repo", [kw("youtube")])).toBe(false);
  });

  it("skips disabled keywords", () => {
    expect(matchesAnyKeyword("https://youtube.com", "v", [kw("youtube", false)])).toBe(false);
  });

  it("skips empty / whitespace-only keywords", () => {
    expect(matchesAnyKeyword("https://anything.com", "anything", [kw("   ", true, "ws")])).toBe(
      false,
    );
    expect(matchesAnyKeyword("https://anything.com", "anything", [kw("", true, "empty")])).toBe(
      false,
    );
  });

  it("tolerates null/undefined title", () => {
    expect(matchesAnyKeyword("https://cat.example", null, [kw("cat")])).toBe(true);
    expect(matchesAnyKeyword("https://cat.example", undefined, [kw("cat")])).toBe(true);
  });

  it("matches if at least one keyword in the list matches", () => {
    const keywords = [kw("nope"), kw("github")];
    expect(matchesAnyKeyword("https://github.com", "", keywords)).toBe(true);
  });

  it("ignores leading/trailing whitespace in keyword", () => {
    expect(matchesAnyKeyword("https://github.com", "", [kw("  github  ")])).toBe(true);
  });

  it("matches non-ascii keyword against percent-encoded url path", () => {
    // Chrome stores URLs in canonical form: non-ASCII path chars are %-encoded.
    // A keyword the user typed in their native script should still match.
    expect(matchesAnyKeyword("https://example.com/%E4%B8%AD%E6%96%87", "", [kw("中文")])).toBe(
      true,
    );
  });

  it("matches non-ascii keyword against percent-encoded query", () => {
    expect(
      matchesAnyKeyword("https://example.com/search?q=%E7%A7%98%E5%AF%86", null, [kw("秘密")]),
    ).toBe(true);
  });

  it("tolerates malformed percent-encoding without throwing", () => {
    expect(() =>
      matchesAnyKeyword("https://example.com/%E4%B8", "broken", [kw("anything")]),
    ).not.toThrow();
    // Falls back to raw url when decoding fails; raw substring still works.
    expect(matchesAnyKeyword("https://example.com/%E4%B8", "broken", [kw("example.com")])).toBe(
      true,
    );
  });
});
