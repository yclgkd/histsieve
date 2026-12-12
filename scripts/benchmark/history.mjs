// HISTSIEVE_RELEASE=1 pnpm build
// RULES=10000 node scripts/benchmark/history.mjs [baseline-dist] [candidate-dist]
// Set CHROME_PATH for another Chrome executable, or SKIP_DELETE=1 to isolate scanning.
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { withChrome } from "./chrome.mjs";

const builds = process.argv.slice(2);
if (!builds.length) builds.push("dist");
const rules = Number(process.env.RULES ?? 1000);
assert(Number.isSafeInteger(rules) && rules > 0, "RULES must be a positive integer");
const skipDelete = process.env.SKIP_DELETE === "1";

// Seed once. Each build receives its own copy of the same synthetic History database.
async function seed({ popup }) {
  return popup.evaluate(async () => {
    for (let start = 0; start < 50_000; start += 48) {
      const batch = [];
      for (let i = start; i < Math.min(start + 48, 50_000); i++) {
        const tag = i % 10 === 0 ? "match-target" : "ordinary";
        const url = `https://test.invalid/${tag}/article/${i}/%E4%B8%AD%E6%96%87-${"example-path-".repeat(6)}`;
        batch.push(chrome.history.addUrl({ url }));
      }
      await Promise.all(batch);
    }
    await chrome.history.search({ text: "", startTime: 0, maxResults: 1 });
    return Date.now() + 100;
  });
}

function configure(count) {
  const missing = (i) =>
    count === 20
      ? `keyword-not-present-${i}`
      : `${((i * 2654435761) >>> 0).toString(36)}-not-found-${i}`;
  const keywords = Array.from({ length: count }, (_, i) => ({
    id: String(i),
    enabled: true,
    value: i === count - 1 ? "match-target" : missing(i),
  }));
  const cleanup = {
    scope: "olderThan",
    olderThanDays: 30,
    onStartup: false,
    intervalEnabled: false,
  };
  return chrome.storage.local.set({
    "histsieve.settings.v1": { enabled: true, keywords, cleanup },
  });
}

function traceHistory(now, skip) {
  Date.now = () => now;
  const trace = { queries: 0, rows: 0, calls: 0, unexpected: 0 };
  globalThis.benchmark = trace;
  const seen = new Set();
  const search = chrome.history.search.bind(chrome.history);
  chrome.history.search = async (query) => {
    const results = await search(query);
    trace.queries++;
    trace.rows += results.length;
    return results;
  };
  const remove = chrome.history.deleteUrl.bind(chrome.history);
  chrome.history.deleteUrl = (details) => {
    const id = /^https:\/\/test\.invalid\/match-target\/article\/(\d+)\//.exec(details.url)?.[1];
    if (!id || Number(id) >= 50_000 || Number(id) % 10 || seen.has(id)) trace.unexpected++;
    seen.add(id);
    trace.calls++;
    return skip ? Promise.resolve() : remove(details);
  };
}

async function clean() {
  let deleted = 0;
  for (let run = 1; run <= 5; run++) {
    const result = await chrome.runtime.sendMessage({
      type: "histsieve.cleanNow",
      expected: { scope: "olderThan", olderThanDays: 30 },
    });
    if (!result.ok || result.failedByKeyword) throw new Error(JSON.stringify(result));
    deleted += result.deletedByKeyword;
    // Wait for native history work even when deleteUrl resolves early.
    await chrome.history.search({ text: "", startTime: 0, maxResults: 1 });
    if (!result.sweepTruncated) return { deleted, runs: run };
  }
  throw new Error("Incomplete cleanup");
}

async function heap(worker, collect = false) {
  if (collect) await worker.send("HeapProfiler.collectGarbage");
  const { usedSize, backingStorageSize } = await worker.send("Runtime.getHeapUsage");
  return usedSize + backingStorageSize;
}

async function measure({ popup, worker }) {
  let peakBytes = await heap(worker, true);
  let active = true;
  const sample = async () => {
    while (active) {
      peakBytes = Math.max(peakBytes, await heap(worker));
      await delay(10);
    }
  };
  const sampling = sample();
  const start = performance.now();
  const result = await popup.evaluate(clean).finally(() => {
    active = false;
  });
  const elapsedMs = performance.now() - start;
  await sampling;
  const retainedBytes = await heap(worker, true);
  return { ...result, elapsedMs, peakBytes, retainedBytes };
}

async function benchmark({ product, popup, worker }, now) {
  await popup.evaluate(configure, rules);
  await delay(250);
  await worker.evaluate(traceHistory, now, skipDelete);
  const metrics = await measure({ popup, worker });
  const trace = await worker.evaluate(() => globalThis.benchmark);
  assert.equal(trace.unexpected, 0);
  assert.equal(trace.calls, 5000);
  assert.equal(metrics.deleted, 5000);
  const { remaining, matches } = await popup.evaluate(async () => {
    const rows = await chrome.history.search({ text: "", startTime: 0, maxResults: 51_000 });
    const fixture = rows.filter((item) => item.url.startsWith("https://test.invalid/"));
    return {
      remaining: fixture.length,
      matches: fixture.filter((item) => item.url.includes("/match-target/")).length,
    };
  });
  assert.equal(matches, skipDelete ? 5000 : 0);
  assert.equal(remaining, skipDelete ? 50_000 : 45_000);
  return { product, rules, skipDelete, ...metrics, ...trace, remaining };
}

const temp = await mkdtemp(join(tmpdir(), "histsieve-fixture-"));
try {
  const fixture = join(temp, "History");
  console.error(
    "Seeding 50,000 synthetic URLs in a temporary profile. This can take several minutes.",
  );
  const now = await withChrome(builds[0], seed, { output: fixture });
  for (const path of builds) {
    const result = await withChrome(path, (session) => benchmark(session, now), { input: fixture });
    console.log(JSON.stringify({ path, ...result }));
  }
} finally {
  await rm(temp, { recursive: true, force: true });
}
