import { describe, expect, it, vi } from "vitest";
import {
  compileKeywords,
  createNeedleMatcher,
  matchesAnyKeyword,
  normalizeKeywordValue,
} from "@/core/matcher";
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

describe("large keyword sets", () => {
  it("searches compiled rules without scanning every rule for each field", () => {
    const needles = Array.from({ length: 1000 }, (_, i) => `keyword-${i}-end`);
    const scan = vi.spyOn(needles, "some");
    const matches = createNeedleMatcher(needles);
    scan.mockClear();
    expect(matches("https://example.com/%E4%B8%AD", "unrelated")).toBe(false);
    expect(matches("https://example.com", "KEYWORD-999-END")).toBe(true);
    expect(scan).not.toHaveBeenCalled();
    scan.mockRestore();
  });

  it("matches literal substrings with shared prefixes, single characters and overlapping pairs", () => {
    const needles = Array.from({ length: 10_000 }, (_, i) => `shared-${i}-end`);
    needles.push("中", "🔍", "πβ", "aab", "bba", "ababa", "\u0000.", "a\u0000");
    const matches = createNeedleMatcher(needles);
    for (const title of [
      "中",
      "🔍",
      "πβ",
      "aaab",
      "bbb",
      "bababa",
      "a",
      "b",
      "ba",
      "a\u0000",
      "\u0000.",
      "shared-9999-end",
      "shared-10000-end",
    ]) {
      expect(matches("", title)).toBe(needles.some((needle) => title.includes(needle)));
    }
    expect(matches("https://example.com/%E4%B8%AD", undefined)).toBe(true);
  });

  it("treats special characters literally across URLs and titles", () => {
    const keywords = [
      kw("  A.B  "),
      kw("secret", false),
      ...Array.from({ length: 1000 }, (_, i) => kw(`rule[${i}]`)),
      kw("中文+"),
      kw("^$.*+?()[]{}|\\"),
      kw("X|Y"),
      kw("foo\\d"),
    ];
    const matches = createNeedleMatcher(compileKeywords(keywords));
    expect(matches("https://a.b/", null)).toBe(true);
    expect(matches("https://example.com/rule[999]", undefined)).toBe(true);
    expect(matches("https://example.com/%E4%B8%AD%E6%96%87%2B", "")).toBe(true);
    expect(matches("https://example.com/%E4", "prefix ^$.*+?()[]{}|\\ suffix")).toBe(true);
    expect(matches("https://example.com/", "X|Y")).toBe(true);
    expect(matches("https://example.com/", "foo\\d")).toBe(true);
    expect(matches("https://axb.example/%E4", "secret foo1 rule9 Y")).toBe(false);
  });

  it("keeps newline matches and repeated calls stable with long keywords", () => {
    const needles = Array.from({ length: 1500 }, (_, i) => String(i).padStart(200, "."));
    needles.push("中文\nreport");
    const matches = createNeedleMatcher(needles);
    expect(matches("https://example.com/%E4%B8%AD%E6%96%87", "Report")).toBe(true);
    expect(matches("https://example.com/", needles.at(-2))).toBe(true);
    expect(matches("https://example.com/", "1499")).toBe(false);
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

  it("skips URL decoding when the raw URL or title already matches", () => {
    const decode = vi.spyOn(globalThis, "decodeURIComponent");
    try {
      const url = "https://example.com/%E4%B8%AD%E6%96%87";
      expect(matchesAnyKeyword(url, "", [kw("example.com")])).toBe(true);
      expect(matchesAnyKeyword(url, "Report", [kw("report")])).toBe(true);
      expect(decode).not.toHaveBeenCalled();
    } finally {
      decode.mockRestore();
    }
  });

  it("preserves matches that cross from the decoded URL into the title", () => {
    const url = "https://example.com/%E4%B8%AD%E6%96%87";
    expect(matchesAnyKeyword(url, "Report", [kw("中文\nREPORT")])).toBe(true);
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
