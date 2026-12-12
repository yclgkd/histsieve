import type { Keyword } from "./types";

const INDEX_THRESHOLD = 128;

export function normalizeKeywordValue(raw: string): string {
  return raw.trim().toLowerCase();
}

export function compileKeywords(keywords: ReadonlyArray<Keyword>): string[] {
  const needles: string[] = [];
  for (const keyword of keywords) {
    if (!keyword.enabled) continue;
    const needle = normalizeKeywordValue(keyword.value);
    if (needle.length === 0) continue;
    needles.push(needle);
  }
  return needles;
}

function safeDecodeUrl(url: string): string {
  try {
    return decodeURIComponent(url);
  } catch {
    return url;
  }
}

function createTextMatcher(needles: ReadonlyArray<string>): (text: string) => boolean {
  if (needles.length < INDEX_THRESHOLD) {
    return (text) => needles.some((needle) => text.includes(needle));
  }

  // Index one adjacent pair of UTF-16 code units per rule. Each bucket is a
  // linked list of indices into the original rules, with -1 as the end marker.
  const singles = new Set<number>();
  const size = 2 ** Math.ceil(Math.log2(needles.length * 2));
  const heads = new Int32Array(size).fill(-1);
  const counts = new Uint32Array(size);
  const next = new Int32Array(needles.length);
  const offsets = new Uint32Array(needles.length);
  function bucket(text: string, i: number): number {
    return (text.charCodeAt(i) * 131 + text.charCodeAt(i + 1)) & (size - 1);
  }

  for (let n = 0; n < needles.length; n++) {
    const value = needles[n]!;
    if (value.length === 0) return () => true;
    if (value.length === 1) {
      singles.add(value.charCodeAt(0));
      continue;
    }
    // Prefer an uncrowded pair so common prefixes do not dominate lookups.
    let key = bucket(value, 0);
    for (let i = 1; i + 1 < value.length && counts[key]; i++) {
      const candidate = bucket(value, i);
      if (counts[candidate]! < counts[key]!) {
        offsets[n] = i;
        key = candidate;
      }
    }
    next[n] = heads[key]!;
    heads[key] = n;
    counts[key]!++;
  }

  return (text) => {
    for (let i = 0; i < text.length; i++) {
      if (singles.size && singles.has(text.charCodeAt(i))) return true;
      if (i + 1 === text.length) break;
      // A hash hit is only a candidate. Verify the entire literal before deletion.
      for (let n = heads[bucket(text, i)]!; n !== -1; n = next[n]!) {
        const start = i - offsets[n]!;
        if (start >= 0 && text.startsWith(needles[n]!, start)) return true;
      }
    }
    return false;
  };
}

export function createNeedleMatcher(needles: ReadonlyArray<string>) {
  if (needles.length === 0) return () => false;

  const includesNeedle = createTextMatcher(needles);
  if (needles.some((needle) => needle.includes("\n"))) {
    // Preserve keywords that span the raw URL, decoded URL, or title boundaries.
    return (url: string, title: string | null | undefined): boolean =>
      includesNeedle(`${url}\n${safeDecodeUrl(url)}\n${title ?? ""}`.toLowerCase());
  }

  return (url: string, title: string | null | undefined): boolean => {
    const raw = url.toLowerCase();
    if (includesNeedle(raw) || (title && includesNeedle(title.toLowerCase()))) return true;
    // Chrome percent-encodes URLs. Decode only when a separate representation can match.
    if (!url.includes("%")) return false;
    const decoded = safeDecodeUrl(url).toLowerCase();
    return decoded !== raw && includesNeedle(decoded);
  };
}

export function matchesAnyNeedle(
  url: string,
  title: string | null | undefined,
  needles: ReadonlyArray<string>,
): boolean {
  return createNeedleMatcher(needles)(url, title);
}

export function matchesAnyKeyword(
  url: string,
  title: string | null | undefined,
  keywords: ReadonlyArray<Keyword>,
): boolean {
  return matchesAnyNeedle(url, title, compileKeywords(keywords));
}
