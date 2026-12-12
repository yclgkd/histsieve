// node scripts/benchmark/options.js > keywords.json
// In an isolated Chrome profile, load dist and import keywords.json.
// Run this as a DevTools snippet on the options page with all keywords hidden.
// It times click handling through synchronous layout, excluding paint.
(async () => {
  const sampleValue = (i) => `keyword-${i}`;
  if (typeof document === "undefined") {
    const keywords = Array.from({ length: 1000 }, (_, i) => ({
      value: sampleValue(i),
      enabled: true,
    }));
    console.log(JSON.stringify({ type: "histsieve.keywords", version: 1, keywords }));
    return;
  }

  const key = "histsieve.settings.v1";
  const stored = (await chrome.storage.local.get(key))[key];
  if (
    stored?.keywords?.length !== 1000 ||
    !stored.keywords.every((rule, i) => rule.value === sampleValue(i))
  ) {
    throw new Error("Only run this on the generated fixture");
  }
  const list = document.querySelector("#kwList");
  const toggle = document.querySelector("#kwPrivacyToggle");
  if (
    document.querySelector("#activeKwCount")?.textContent !== "1000" ||
    list.children.length < 5 ||
    list.querySelector('input[type="checkbox"]')
  ) {
    throw new Error("Start with 1,000 enabled rules and all rows masked");
  }

  async function sample(button) {
    const start = performance.now();
    button.click();
    await Promise.resolve();
    const nodes = list.querySelectorAll("*").length;
    void list.offsetHeight;
    const ms = performance.now() - start;
    await new Promise((resolve) => setTimeout(resolve, 50));
    return { ms, nodes };
  }

  const times = [];
  for (let i = 0; i < 5; i++) {
    const row = list.children[i];
    const { ms } = await sample(row.querySelector(".keyword-value"));
    if (!list.children[i].querySelector('input[type="checkbox"]')) {
      throw new Error("Row did not expand");
    }
    times.push(ms);
  }
  const expanded = await sample(toggle);
  if (list.querySelectorAll('input[type="checkbox"]').length !== list.children.length) {
    throw new Error("Visible rows did not expand");
  }
  return {
    visibleRows: list.children.length,
    listElements: expanded.nodes,
    rowMedianMs: times.sort((a, b) => a - b)[2],
    showKeywordsMs: expanded.ms,
  };
})();
