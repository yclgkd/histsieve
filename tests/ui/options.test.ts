// @vitest-environment jsdom

import { afterEach, describe, expect, it, vi } from "vitest";
import type { Settings } from "@/core/types";
import { LAST_CLEAN_AT_KEY } from "@/platform/chrome";
import { mockSettingsStorage } from "./settings-storage";

const messages: Record<string, string> = {
  btnCleanAll: "Delete all browser history",
  btnCleanDisabled: "Enable HistSieve to clean history",
  btnCleanOlder: "Delete history older than $1$ days",
  btnConfirmAll: "Click again to confirm",
  popupCleaning: "Cleaning...",
  popupCleanedOk: "Done.",
  popupCleanedPartial: "Partly cleaned.",
  popupCleanedFail: "Cleanup failed.",
  popupCleanupSettingsChanged: "Cleanup settings changed. Review them and try again.",
  popupNever: "Not yet",
  statusSaved: "Saved",
  statusSaveFailed: "Save failed.",
  hintClickToEdit: "Click to edit",
  hintClickToReveal: "Click to reveal",
  keywordToggleLabel: "Enable keyword: $1$",
  keywordEditLabel: "Edit keyword: $1$",
  keywordHiddenRevealLabel: "Reveal hidden keyword",
  keywordDeleteLabel: "Delete keyword: $1$",
  keywordDeleteConfirm: "Delete keyword $1$?",
  keywordEditInputLabel: "Keyword value",
  btnShowKeywords: "Show keywords",
  btnHideKeywords: "Hide keywords",
  kwFound: "$1$ found",
  kwNoMatches: "No matching keywords.",
  kwEmpty: "No keywords yet.",
  keywordDuplicate: "Keyword already exists.",
  keywordInvalid: "Keyword must be 1-200 characters.",
  importEmpty: "No valid keywords found in file.",
  importError: "Import failed: invalid file format.",
  importDone: "Imported $1$ keywords.",
  importDoneMerge: "Imported $1$, skipped $2$.",
  importDoneReplace: "Replaced with $1$ keywords.",
};

const baseSettings = (): Settings => ({
  enabled: true,
  keywords: [
    { id: "youtube", value: "youtube.com", enabled: true },
    { id: "github", value: "github.com", enabled: true },
  ],
  cleanup: {
    intervalEnabled: true,
    intervalHours: 24,
    onStartup: true,
    scope: "olderThan",
    olderThanDays: 30,
  },
  lastCleanAt: null,
});

function setupChrome(): void {
  const getMessage = vi.fn((key: string, subs?: string | string[]) => {
    const template = messages[key] ?? key;
    const values = subs === undefined ? [] : Array.isArray(subs) ? subs : [subs];
    return template.replace(/\$(\d+)\$/g, (_, index) => values[Number(index) - 1] ?? "");
  });
  (globalThis as unknown as { chrome: unknown }).chrome = {
    i18n: { getMessage, getUILanguage: vi.fn(() => "en-US") },
    runtime: { sendMessage: vi.fn(async () => ({ ok: true, sweepTruncated: false })) },
  };
}

function setupDom(): void {
  document.body.innerHTML = `
    <input id="enabled" type="checkbox" />
    <input id="intervalEnabled" type="checkbox" />
    <input id="intervalHours" type="number" />
    <input id="onStartup" type="checkbox" />
    <input type="radio" name="scope" value="olderThan" />
    <input type="radio" name="scope" value="all" />
    <input id="olderThanDays" type="number" />
    <span id="lastClean"></span>
    <span id="activeKwCount"></span>
    <button id="cleanNow" type="button"></button>
    <form id="kwForm"><input id="kwInput" /><button type="submit">Add</button></form>
    <p id="kwError"></p>
    <button id="kwPrivacyToggle" type="button"></button>
    <button id="kwImport" type="button"></button>
    <button id="kwExport" type="button"></button>
    <input id="kwImportFile" type="file" />
    <nav id="kwPages" hidden>
      <input id="kwSearch" type="search" />
      <button id="kwPrev" type="button"></button>
      <span id="kwRange"></span>
      <button id="kwNext" type="button"></button>
    </nav>
    <ul id="kwList"></ul>
    <p id="kwEmpty" class="hidden"></p>
    <span id="appVersion"></span>
    <div id="saveStatus"><span id="saveStatusText"></span></div>
    <dialog id="importModeDialog"><p id="importModeMessage"></p></dialog>
  `;
}

async function loadOptions(initial: Settings, initialTimestamp?: number) {
  const storage = await mockSettingsStorage(initial, initialTimestamp);
  await import("@/ui/options/options");
  await vi.waitFor(() =>
    expect(document.querySelector("#activeKwCount")!.textContent).toBe(
      String(initial.keywords.filter((keyword) => keyword.enabled).length),
    ),
  );
  return storage;
}

afterEach(() => {
  vi.useRealTimers();
  vi.resetModules();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  document.body.innerHTML = "";
  delete (globalThis as unknown as { chrome?: unknown }).chrome;
});

function setImportFile(content: string): void {
  const fileInput = document.querySelector<HTMLInputElement>("#kwImportFile")!;
  Object.defineProperty(fileInput, "files", {
    value: [{ text: async () => content }],
    configurable: true,
  });
  fileInput.dispatchEvent(new Event("change", { bubbles: true }));
}

// chooseImportMode awaits the <dialog>; jsdom has no real modal, so resolve it
// synchronously by closing the dialog with the chosen returnValue.
function stubImportMode(mode: "merge" | "replace"): void {
  const dialog = document.querySelector<HTMLDialogElement>("#importModeDialog")!;
  dialog.showModal = vi.fn(() => {
    dialog.returnValue = mode;
    dialog.dispatchEvent(new Event("close"));
  });
}

const exportFile = (keywords: { value: string; enabled: boolean }[]): string =>
  JSON.stringify({ type: "histsieve.keywords", version: 1, keywords });

function clickAfterPotentialInputBlur(control: HTMLElement, input: HTMLInputElement): void {
  control.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true }));
  // Real browsers blur the input on mouseup when clicking a label-wrapped
  // checkbox, even if mousedown.preventDefault was called. Simulate that here.
  input.dispatchEvent(new FocusEvent("blur", { bubbles: false, relatedTarget: control }));
  control.click();
}

async function clickWhileEditing(control: HTMLElement, editor: HTMLInputElement): Promise<void> {
  const row = control.closest("li")!;
  const index = Array.from(row.parentElement!.children).indexOf(row);
  const press = new MouseEvent("mousedown", { bubbles: true, cancelable: true });
  if (control.dispatchEvent(press)) editor.blur();
  // Let blur-triggered writes settle while the mouse is still down. Chrome
  // only delivers the click if the original target survives until release.
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(control.isConnected).toBe(true);
  expect(rowAt(index)).toBe(row);
  control.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
  control.click();
}

function rowAt(index: number): HTMLLIElement {
  return document.querySelectorAll<HTMLLIElement>("#kwList li")[index]!;
}

function disclose(index = 0): HTMLLIElement {
  rowAt(index).querySelector<HTMLButtonElement>(".keyword-value")!.click();
  return rowAt(index);
}

function startEditAt(index = 0): HTMLInputElement {
  disclose(index);
  rowAt(index).querySelector<HTMLButtonElement>(".keyword-value")!.click();
  return rowAt(index).querySelector<HTMLInputElement>("input[name='keyword-value']")!;
}

function makeKeywords(length: number) {
  return Array.from({ length }, (_, i) => ({ id: String(i), value: `rule-${i}`, enabled: true }));
}

function searchKeywords(value: string): HTMLInputElement {
  const search = document.querySelector<HTMLInputElement>("#kwSearch")!;
  search.value = value;
  search.dispatchEvent(new Event("input", { bubbles: true }));
  return search;
}

describe("options page", () => {
  it("shows search only above one page and clears the filter when the list shrinks", async () => {
    setupChrome();
    setupDom();
    const storage = await loadOptions({ ...baseSettings(), keywords: makeKeywords(50) });
    const pages = document.querySelector<HTMLElement>("#kwPages")!;
    expect(pages.hidden).toBe(true);
    const keywords = makeKeywords(51);
    keywords[50] = { id: "50", value: "Example.中文", enabled: false };
    storage.emitStorageChange({ ...baseSettings(), keywords });
    expect(pages.hidden).toBe(false);
    const search = searchKeywords("  PLE.中  ");
    expect(document.querySelector("#kwRange")!.textContent).toBe("1 found");
    expect(rowAt(0).dataset.keywordId).toBe("50");
    expect(rowAt(0).classList.contains("disabled")).toBe(true);
    expect(rowAt(0).textContent).not.toContain("Example");
    expect(document.querySelector("#activeKwCount")!.textContent).toBe("50");
    expect(storage.saveSettings).not.toHaveBeenCalled();
    vi.spyOn(window, "confirm").mockReturnValue(true);
    disclose().querySelector<HTMLButtonElement>("button.danger")!.click();
    await vi.waitFor(() => expect(pages.hidden).toBe(true));
    expect(search.value).toBe("");
    expect(document.querySelectorAll("#kwList li")).toHaveLength(50);
    expect(storage.saveSettings.mock.calls[0]![0].keywords).toHaveLength(50);
  });

  it("filters before pagination and resets the page on search and clear", async () => {
    setupChrome();
    setupDom();
    await loadOptions({ ...baseSettings(), keywords: makeKeywords(160) });
    const next = document.querySelector<HTMLButtonElement>("#kwNext")!;
    const range = document.querySelector("#kwRange")!;
    next.click();
    await vi.waitFor(() => expect(rowAt(0).dataset.keywordId).toBe("50"));
    searchKeywords("rule-1");
    expect(range.textContent).toBe("1–50 / 71");
    expect(rowAt(0).dataset.keywordId).toBe("1");
    next.click();
    await vi.waitFor(() => expect(range.textContent).toBe("51–71 / 71"));
    expect(rowAt(20).dataset.keywordId).toBe("159");
    searchKeywords("missing");
    expect(document.querySelector("#kwList")!.children).toHaveLength(0);
    expect(document.querySelector("#kwEmpty")!.textContent).toBe("No matching keywords.");
    expect(document.querySelector<HTMLElement>("#kwPages")!.hidden).toBe(false);
    expect(next.hidden).toBe(true);
    searchKeywords("");
    expect(range.textContent).toBe("1–50 / 160");
    expect(next.hidden).toBe(false);
    expect(rowAt(0).dataset.keywordId).toBe("0");
  });

  it("rechecks edited matches and clears private search text on blur even with masked rows", async () => {
    setupChrome();
    setupDom();
    const storage = await loadOptions({ ...baseSettings(), keywords: makeKeywords(60) });
    const search = searchKeywords("rule-59");
    const editor = startEditAt();
    editor.value = "renamed";
    editor.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter" }));
    await vi.waitFor(() => expect(document.querySelector("#kwList")!.children).toHaveLength(0));
    expect(storage.saveSettings.mock.calls[0]![0].keywords[59]!.value).toBe("renamed");
    searchKeywords("renamed");
    expect(rowAt(0).textContent).not.toContain("renamed");
    window.dispatchEvent(new Event("blur"));
    expect(search.value).toBe("");
    expect(document.querySelector("#kwRange")!.textContent).toBe("1–50 / 60");
  });

  it("preserves an invalid edit and the previous search when filtering would hide it", async () => {
    setupChrome();
    setupDom();
    const storage = await loadOptions({ ...baseSettings(), keywords: makeKeywords(60) });
    const search = searchKeywords("rule-55");
    const editor = startEditAt();
    editor.value = "rule-1";
    searchKeywords("rule-2");
    await vi.waitFor(() => expect(search.value).toBe("rule-55"));
    expect(document.activeElement).toBe(editor);
    expect(editor.value).toBe("rule-1");
    expect(storage.saveSettings).not.toHaveBeenCalled();
  });

  it.each([false, true])("switches filtered rows in one click (visible %s)", async (visible) => {
    setupChrome();
    setupDom();
    const { saveSettings } = await loadOptions({ ...baseSettings(), keywords: makeKeywords(60) });
    searchKeywords("rule-5");
    if (visible) document.querySelector<HTMLButtonElement>("#kwPrivacyToggle")!.click();
    else disclose();
    rowAt(0).querySelector<HTMLButtonElement>(".keyword-value")!.click();
    const editor = rowAt(0).querySelector<HTMLInputElement>(".keyword-edit")!;
    editor.value = "renamed";
    await clickWhileEditing(rowAt(1).querySelector<HTMLButtonElement>(".keyword-value")!, editor);

    await vi.waitFor(() => expect(rowAt(0).dataset.keywordId).toBe("50"));
    expect(saveSettings).toHaveBeenCalledTimes(1);
    expect(saveSettings.mock.calls[0]![0].keywords[5]!.value).toBe("renamed");
    if (visible) {
      expect(document.activeElement).toBe(rowAt(0).querySelector(".keyword-edit"));
    } else {
      expect(rowAt(0).textContent).toContain("rule-50");
      expect(rowAt(1).classList.contains("masked")).toBe(true);
    }
  });

  it("keeps rows masked if focus is lost while saving a switch to another result", async () => {
    setupChrome();
    setupDom();
    const storage = await loadOptions({ ...baseSettings(), keywords: makeKeywords(60) });
    let finishSave!: () => void;
    storage.saveSettings.mockImplementationOnce(async (next) => {
      await new Promise<void>((resolve) => {
        finishSave = resolve;
      });
      storage.emitStorageChange(next);
    });

    const search = searchKeywords("rule-1");
    const editor = startEditAt();
    editor.value = "renamed";
    await clickWhileEditing(rowAt(1).querySelector<HTMLButtonElement>(".keyword-value")!, editor);
    window.dispatchEvent(new Event("blur"));
    finishSave();

    await vi.waitFor(() =>
      expect(document.querySelector("#saveStatusText")!.textContent).toBe("Saved"),
    );
    expect(search.value).toBe("");
    expect(rowAt(10).dataset.keywordId).toBe("10");
    expect(document.querySelector("#kwList li:not(.masked)")).toBeNull();
  });

  it("disables the edited rule before removing it from the filtered list", async () => {
    setupChrome();
    setupDom();
    const { saveSettings } = await loadOptions({ ...baseSettings(), keywords: makeKeywords(60) });
    searchKeywords("rule-5");
    const editor = startEditAt();
    editor.value = "renamed";
    await clickWhileEditing(rowAt(0).querySelector<HTMLElement>(".slider")!, editor);

    await vi.waitFor(() =>
      expect(document.querySelector("#activeKwCount")!.textContent).toBe("59"),
    );
    const saved = saveSettings.mock.calls.at(-1)![0].keywords;
    expect(saved[5]).toEqual({ id: "5", value: "renamed", enabled: false });
    expect(saved[50]!.enabled).toBe(true);
    expect(rowAt(0).dataset.keywordId).toBe("50");
  });

  it.each([true, false])("deletes a renamed match only on confirmation (%s)", async (accept) => {
    setupChrome();
    setupDom();
    const { saveSettings } = await loadOptions({ ...baseSettings(), keywords: makeKeywords(60) });
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(accept);
    searchKeywords("rule-59");
    const editor = startEditAt();
    editor.value = "renamed";
    await clickWhileEditing(rowAt(0).querySelector<HTMLButtonElement>("button.danger")!, editor);

    await vi.waitFor(() => expect(confirm).toHaveBeenCalledWith("Delete keyword renamed?"));
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(document.querySelector("#kwList")!.children).toHaveLength(0);
    const saved = saveSettings.mock.calls.at(-1)![0].keywords;
    expect(saved).toHaveLength(accept ? 59 : 60);
    expect(saved[59]?.value).toBe(accept ? undefined : "renamed");
  });

  it("restores the switch and keeps the draft when the filtered edit fails to save", async () => {
    setupChrome();
    setupDom();
    const { saveSettings } = await loadOptions({ ...baseSettings(), keywords: makeKeywords(60) });
    vi.spyOn(console, "warn").mockImplementation(() => {});
    saveSettings.mockRejectedValueOnce(new Error("storage unavailable"));
    searchKeywords("rule-59");
    const editor = startEditAt();
    editor.value = "retry";
    const checkbox = rowAt(0).querySelector<HTMLInputElement>('input[type="checkbox"]')!;
    await clickWhileEditing(rowAt(0).querySelector<HTMLElement>(".slider")!, editor);

    await vi.waitFor(() => expect(checkbox.checked).toBe(true));
    expect(saveSettings).toHaveBeenCalledTimes(1);
    expect(document.activeElement).toBe(editor);
    expect(editor.value).toBe("retry");
    await clickWhileEditing(rowAt(0).querySelector<HTMLElement>(".slider")!, editor);
    await vi.waitFor(() => expect(document.querySelector("#kwList")!.children).toHaveLength(0));
    expect(saveSettings.mock.calls.at(-1)![0].keywords[59]).toEqual({
      id: "59",
      value: "retry",
      enabled: false,
    });
  });

  it("keeps unrelated rows and drafts during local and external updates", async () => {
    setupChrome();
    setupDom();
    const initial = baseSettings();
    const storage = await loadOptions(initial);
    const second = rowAt(1);
    const editor = startEditAt();
    editor.value = "unfinished";
    expect(rowAt(1)).toBe(second);
    storage.emitStorageChange({ ...initial, enabled: false });
    expect(document.activeElement).toBe(editor);
    expect(editor.value).toBe("unfinished");
    expect(rowAt(1)).toBe(second);
    editor.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter" }));
    await vi.waitFor(() => expect(rowAt(0).textContent).toContain("unfinished"));
    expect(rowAt(1)).toBe(second);
    expect(rowAt(0).querySelector("button.danger")?.ariaLabel).toBe("Delete keyword: unfinished");
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(true);
    rowAt(0).querySelector<HTMLButtonElement>("button.danger")!.click();
    await vi.waitFor(() => expect(document.querySelectorAll("#kwList li")).toHaveLength(1));
    expect(confirm).toHaveBeenCalledWith("Delete keyword unfinished?");
    expect(rowAt(0)).toBe(second);
  });

  it("does not save a stale edit when another page updates the same keyword", async () => {
    setupChrome();
    setupDom();
    const initial = baseSettings();
    const storage = await loadOptions(initial);
    const editor = startEditAt();
    const row = rowAt(0);
    // Chrome blurs focused inputs during removal, unlike jsdom.
    vi.spyOn(row, "remove").mockImplementation(() => {
      editor.blur();
      row.parentNode!.removeChild(row);
    });

    const updated = baseSettings();
    updated.keywords[0]!.value = "updated.example";
    storage.emitStorageChange(updated);

    expect(storage.saveSettings).not.toHaveBeenCalled();
    expect(rowAt(0).textContent).toContain("updated.example");
    expect(rowAt(0).querySelector(".keyword-edit")).toBeNull();
  });

  it("keeps an invalid edit active when clicking another visible keyword", async () => {
    setupChrome();
    setupDom();
    const { saveSettings } = await loadOptions(baseSettings());
    document.querySelector<HTMLButtonElement>("#kwPrivacyToggle")!.click();
    rowAt(0).querySelector<HTMLButtonElement>(".keyword-value")!.click();
    const editor = rowAt(0).querySelector<HTMLInputElement>(".keyword-edit")!;
    editor.value = "github.com";
    clickAfterPotentialInputBlur(
      rowAt(1).querySelector<HTMLButtonElement>(".keyword-value")!,
      editor,
    );

    expect(document.activeElement).toBe(editor);
    expect(editor.getAttribute("aria-invalid")).toBe("true");
    expect(saveSettings).not.toHaveBeenCalled();
    editor.value = "corrected.example";
    editor.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter" }));
    await vi.waitFor(() => expect(rowAt(0).textContent).toContain("corrected.example"));
    expect(saveSettings.mock.calls[0]![0].keywords[1]!.value).toBe("github.com");
  });

  it("bounds the rendered page and preserves privacy, totals and navigation after deletion", async () => {
    setupChrome();
    setupDom();
    const storage = await loadOptions({ ...baseSettings(), keywords: makeKeywords(101) });
    const list = document.querySelector("#kwList")!;
    const prev = document.querySelector<HTMLButtonElement>("#kwPrev")!;
    const next = document.querySelector<HTMLButtonElement>("#kwNext")!;
    expect(list.children).toHaveLength(50);
    expect(document.querySelector<HTMLElement>("#kwPages")!.hidden).toBe(false);
    expect(prev.disabled).toBe(true);
    expect(next.disabled).toBe(false);
    expect(document.querySelector("#activeKwCount")!.textContent).toBe("101");
    disclose(0);
    next.click();
    await vi.waitFor(() => expect(rowAt(0).dataset.keywordId).toBe("50"));
    expect(list.textContent).not.toContain("rule-");
    document.querySelector<HTMLButtonElement>("#kwPrivacyToggle")!.click();
    expect(rowAt(0).textContent).toContain("rule-50");
    next.click();
    await vi.waitFor(() => expect(rowAt(0).textContent).toContain("rule-100"));
    expect(next.disabled).toBe(true);
    expect(list.children).toHaveLength(1);
    vi.spyOn(window, "confirm").mockReturnValue(true);
    rowAt(0).querySelector<HTMLButtonElement>("button.danger")!.click();
    await vi.waitFor(() => expect(list.children).toHaveLength(50));
    expect(rowAt(0).dataset.keywordId).toBe("50");
    expect(document.querySelector("#activeKwCount")!.textContent).toBe("100");
    expect(storage.saveSettings.mock.calls.at(-1)![0].keywords).toHaveLength(100);
    prev.click();
    await vi.waitFor(() => expect(rowAt(0).dataset.keywordId).toBe("0"));
    expect(rowAt(0).textContent).toContain("rule-0");
    window.dispatchEvent(new Event("blur"));
    expect(list.textContent).not.toContain("rule-");
    storage.emitStorageChange(baseSettings());
    expect(document.querySelector<HTMLElement>("#kwPages")!.hidden).toBe(true);
    expect(list.children).toHaveLength(2);
  });

  it("validates the pending edit before paging and saves it only once", async () => {
    setupChrome();
    setupDom();
    const { saveSettings } = await loadOptions({ ...baseSettings(), keywords: makeKeywords(51) });
    const next = document.querySelector<HTMLButtonElement>("#kwNext")!;
    const editor = startEditAt();
    editor.value = "rule-50";
    next.click();
    await Promise.resolve();
    expect(editor.getAttribute("aria-invalid")).toBe("true");
    expect(document.activeElement).toBe(editor);
    expect(saveSettings).not.toHaveBeenCalled();
    editor.value = "changed";
    next.click();
    await vi.waitFor(() => expect(rowAt(0).dataset.keywordId).toBe("50"));
    expect(saveSettings).toHaveBeenCalledTimes(1);
    expect(saveSettings.mock.calls[0]![0].keywords[0]!.value).toBe("changed");
    document.querySelector<HTMLButtonElement>("#kwPrev")!.click();
    await vi.waitFor(() => expect(rowAt(0).dataset.keywordId).toBe("0"));
    expect(rowAt(0).textContent).not.toContain("changed");
    expect(disclose().textContent).toContain("changed");
  });

  it("shows the page containing an added keyword and resets to the first page on replace", async () => {
    setupChrome();
    setupDom();
    await loadOptions({ ...baseSettings(), keywords: makeKeywords(50) });
    const range = document.querySelector("#kwRange")!;
    const input = document.querySelector<HTMLInputElement>("#kwInput")!;
    const form = document.querySelector<HTMLFormElement>("#kwForm")!;
    input.value = "rule-50";
    form.requestSubmit();
    await vi.waitFor(() => expect(range.textContent).toBe("51–51 / 51"));
    expect(document.querySelector<HTMLElement>("#kwPages")!.hidden).toBe(false);
    const search = searchKeywords("rule-50");
    input.value = "new-rule";
    form.requestSubmit();
    await vi.waitFor(() => expect(range.textContent).toBe("51–52 / 52"));
    expect(search.value).toBe("");
    expect(disclose(1).textContent).toContain("new-rule");
    searchKeywords("new-rule");
    stubImportMode("replace");
    setImportFile(exportFile(makeKeywords(60)));
    await vi.waitFor(() => expect(range.textContent).toBe("1–50 / 60"));
    expect(search.value).toBe("");
    expect(disclose().textContent).toContain("rule-0");
  });

  it("keeps the editor available for retry when paging fails to save", async () => {
    setupChrome();
    setupDom();
    const { saveSettings } = await loadOptions({ ...baseSettings(), keywords: makeKeywords(51) });
    vi.spyOn(console, "warn").mockImplementation(() => {});
    saveSettings.mockRejectedValueOnce(new Error("storage unavailable"));
    const editor = startEditAt();
    editor.value = "retry";
    const next = document.querySelector<HTMLButtonElement>("#kwNext")!;
    clickAfterPotentialInputBlur(next, editor);
    await vi.waitFor(() =>
      expect(document.querySelector("#saveStatusText")!.textContent).toBe("Save failed."),
    );
    expect(editor.isConnected).toBe(true);
    expect(saveSettings).toHaveBeenCalledTimes(1);
    next.click();
    await vi.waitFor(() => expect(rowAt(0).dataset.keywordId).toBe("50"));
    expect(saveSettings.mock.calls[1]![0].keywords[0]!.value).toBe("retry");
  });

  it("keeps an active edit intact while the cleanup timestamp changes", async () => {
    setupChrome();
    setupDom();
    const storage = await loadOptions({ ...baseSettings(), lastCleanAt: 1000 }, 2000);
    const editor = startEditAt();
    editor.value = "unfinished edit";
    editor.setSelectionRange(2, 6);
    storage.get.mockClear();
    storage.publish({ [LAST_CLEAN_AT_KEY]: 3000 });
    await vi.waitFor(() =>
      expect(document.querySelector("#lastClean")!.textContent).toBe(
        new Date(3000).toLocaleString("en-US"),
      ),
    );
    expect(storage.get).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(editor);
    expect([editor.value, editor.selectionStart, editor.selectionEnd]).toEqual([
      "unfinished edit",
      2,
      6,
    ]);
    storage.publish({ [LAST_CLEAN_AT_KEY]: undefined });
    expect(document.querySelector("#lastClean")!.textContent).toBe(
      new Date(1000).toLocaleString("en-US"),
    );
    expect(storage.saveSettings).not.toHaveBeenCalled();
  });

  it("keeps the latest timestamp when a pending settings write finishes", async () => {
    setupChrome();
    setupDom();
    const initial = { ...baseSettings(), lastCleanAt: 1000 };
    const storage = await loadOptions(initial, 2000);
    let finishSave!: () => void;
    storage.saveSettings.mockImplementationOnce(async (next) => {
      await new Promise<void>((resolve) => {
        finishSave = resolve;
      });
      storage.emitStorageChange(next);
    });
    document.querySelector<HTMLInputElement>("#enabled")!.click();
    storage.publish({ [LAST_CLEAN_AT_KEY]: 3000 });
    finishSave();
    await vi.waitFor(() =>
      expect(document.querySelector("#saveStatusText")!.textContent).toBe("Saved"),
    );
    expect(document.querySelector("#lastClean")!.textContent).toBe(
      new Date(3000).toLocaleString("en-US"),
    );
    storage.publish({ [LAST_CLEAN_AT_KEY]: undefined });
    await vi.waitFor(() =>
      expect(document.querySelector("#lastClean")!.textContent).toBe(
        new Date(1000).toLocaleString("en-US"),
      ),
    );
  });

  it("rerenders immediately after deleting a keyword saved by this page", async () => {
    setupChrome();
    setupDom();
    const { saveSettings } = await loadOptions(baseSettings());
    vi.spyOn(window, "confirm").mockReturnValue(true);

    document.querySelector<HTMLButtonElement>("#kwPrivacyToggle")!.click();
    document.querySelector<HTMLButtonElement>("#kwList li button.danger")!.click();

    await vi.waitFor(() => expect(document.querySelectorAll("#kwList li")).toHaveLength(1));
    expect(document.querySelector("#activeKwCount")!.textContent).toBe("1");
    expect(saveSettings.mock.calls[0]![0].keywords.map((k: { value: string }) => k.value)).toEqual([
      "github.com",
    ]);
  });

  it("updates the active keyword count when a keyword is disabled", async () => {
    setupChrome();
    setupDom();
    await loadOptions(baseSettings());

    document.querySelector<HTMLButtonElement>("#kwPrivacyToggle")!.click();
    document.querySelector<HTMLInputElement>("#kwList li input[type='checkbox']")!.click();

    await vi.waitFor(() => expect(document.querySelector("#activeKwCount")!.textContent).toBe("1"));
    expect(document.querySelector("#kwList li")!.classList.contains("disabled")).toBe(true);
  });

  it("renders keyword controls with accessible names", async () => {
    setupChrome();
    setupDom();
    await loadOptions(baseSettings());

    document.querySelector<HTMLButtonElement>("#kwPrivacyToggle")!.click();

    const firstRow = document.querySelector<HTMLLIElement>("#kwList li")!;
    expect(firstRow.querySelector<HTMLInputElement>("input[type='checkbox']")!.ariaLabel).toBe(
      "Enable keyword: youtube.com",
    );
    expect(firstRow.querySelector<HTMLButtonElement>(".keyword-value")!.ariaLabel).toBe(
      "Edit keyword: youtube.com",
    );
    const deleteButton = firstRow.querySelector<HTMLButtonElement>("button.danger")!;
    expect(deleteButton.ariaLabel).toBe("Delete keyword: youtube.com");
    expect(deleteButton.title).toBe("Delete keyword: youtube.com");
    expect(deleteButton.textContent?.trim()).toBe("");
    expect(deleteButton.querySelector("svg.trash-icon")).not.toBeNull();
  });

  it("hides keyword values by default until they are revealed", async () => {
    setupChrome();
    setupDom();
    await loadOptions(baseSettings());

    const toggle = document.querySelector<HTMLButtonElement>("#kwPrivacyToggle")!;
    const keywordValues = () =>
      Array.from(document.querySelectorAll<HTMLButtonElement>("#kwList li .keyword-value")).map(
        (button) => button.textContent,
      );

    expect(keywordValues()).toEqual(["••••••", "••••••"]);
    expect(toggle.textContent).toBe("Show keywords");
    expect(toggle.getAttribute("aria-pressed")).toBe("false");
    expect(document.querySelector<HTMLButtonElement>("#kwList li .keyword-value")!.ariaLabel).toBe(
      "Reveal hidden keyword",
    );
    expect(document.querySelector("#kwList li input[type='checkbox']")).toBeNull();
    expect(document.querySelector("#kwList li button.danger")).toBeNull();

    toggle.click();

    await vi.waitFor(() => expect(keywordValues()).toEqual(["youtube.com", "github.com"]));
    expect(toggle.textContent).toBe("Hide keywords");
    expect(toggle.getAttribute("aria-pressed")).toBe("true");

    toggle.click();

    await vi.waitFor(() => expect(keywordValues()).toEqual(["••••••", "••••••"]));
    expect(toggle.textContent).toBe("Show keywords");
    expect(toggle.getAttribute("aria-pressed")).toBe("false");
  });

  it("hides keyword management controls until keywords are revealed", async () => {
    setupChrome();
    setupDom();
    const { saveSettings } = await loadOptions(baseSettings());

    const firstRow = document.querySelector<HTMLLIElement>("#kwList li")!;
    expect(firstRow.querySelector("input[type='checkbox']")).toBeNull();
    expect(firstRow.querySelector("button.danger")).toBeNull();

    expect(saveSettings).not.toHaveBeenCalled();

    document.querySelector<HTMLButtonElement>("#kwPrivacyToggle")!.click();

    await vi.waitFor(() =>
      expect(document.querySelector("#kwList li input[type='checkbox']")).not.toBeNull(),
    );
    const revealedRow = document.querySelector<HTMLLIElement>("#kwList li")!;
    expect(revealedRow.querySelector<HTMLInputElement>("input[type='checkbox']")!.disabled).toBe(
      false,
    );
    expect(revealedRow.querySelector<HTMLButtonElement>("button.danger")!.disabled).toBe(false);
  });

  it("discloses one hidden row on first click without entering edit mode", async () => {
    setupChrome();
    setupDom();
    await loadOptions(baseSettings());

    disclose(0);

    const firstRow = rowAt(0);
    const secondRow = rowAt(1);
    expect(firstRow.querySelector("input[name='keyword-value']")).toBeNull();
    expect(firstRow.querySelector<HTMLButtonElement>(".keyword-value")!.textContent).toBe(
      "youtube.com",
    );
    expect(firstRow.querySelector<HTMLInputElement>("input[type='checkbox']")!.ariaLabel).toBe(
      "Enable keyword: youtube.com",
    );
    expect(firstRow.querySelector<HTMLButtonElement>("button.danger")!.ariaLabel).toBe(
      "Delete keyword: youtube.com",
    );
    expect(secondRow.querySelector("input[type='checkbox']")).toBeNull();
    expect(secondRow.querySelector("button.danger")).toBeNull();
  });

  it("enters edit mode on second click of the disclosed value", async () => {
    setupChrome();
    setupDom();
    await loadOptions(baseSettings());

    const input = startEditAt(0);
    expect(input.value).toBe("youtube.com");
    expect(document.activeElement).toBe(input);
  });

  it("toggles a disclosed keyword on a single click (no edit mode)", async () => {
    setupChrome();
    setupDom();
    const { saveSettings } = await loadOptions(baseSettings());

    disclose(0);
    const checkbox = rowAt(0).querySelector<HTMLInputElement>("input[type='checkbox']")!;
    checkbox.click();

    await vi.waitFor(() =>
      expect(saveSettings.mock.calls.at(-1)![0].keywords[0]!.enabled).toBe(false),
    );
  });

  it("keeps the edit input active when toggling the switch in edit mode", async () => {
    setupChrome();
    setupDom();
    const { saveSettings } = await loadOptions(baseSettings());

    const input = startEditAt(0);
    input.value = "draft.example";
    const checkbox = rowAt(0).querySelector<HTMLInputElement>("input[type='checkbox']")!;

    clickAfterPotentialInputBlur(checkbox, input);

    // After commit, the input was swapped for a value button locally.
    await vi.waitFor(() =>
      expect(rowAt(0).querySelector(".keyword-value")?.textContent).toBe("draft.example"),
    );
    expect(saveSettings).toHaveBeenCalled();
    // Row is still disclosed (switch + value-button + delete still present).
    expect(rowAt(0).querySelector("input[type='checkbox']")).not.toBeNull();
    expect(rowAt(0).querySelector("button.danger")).not.toBeNull();
  });

  it("toggles on every switch click without collapsing the row", async () => {
    setupChrome();
    setupDom();
    const { saveSettings } = await loadOptions(baseSettings());

    disclose(0);
    let checkbox = rowAt(0).querySelector<HTMLInputElement>("input[type='checkbox']")!;
    checkbox.click();
    await vi.waitFor(() =>
      expect(saveSettings.mock.calls.at(-1)![0].keywords[0]!.enabled).toBe(false),
    );

    checkbox = rowAt(0).querySelector<HTMLInputElement>("input[type='checkbox']")!;
    checkbox.click();
    await vi.waitFor(() =>
      expect(saveSettings.mock.calls.at(-1)![0].keywords[0]!.enabled).toBe(true),
    );

    // Row remains disclosed after both toggles.
    expect(rowAt(0).classList.contains("masked")).toBe(false);
  });

  it("deletes a disclosed keyword on a single click of the delete button", async () => {
    setupChrome();
    setupDom();
    const { saveSettings } = await loadOptions(baseSettings());
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(true);

    disclose(0);
    rowAt(0).querySelector<HTMLButtonElement>("button.danger")!.click();

    await vi.waitFor(() => expect(document.querySelectorAll("#kwList li")).toHaveLength(1));
    expect(
      saveSettings.mock.calls.at(-1)![0].keywords.map((k: { value: string }) => k.value),
    ).toEqual(["github.com"]);
    expect(confirm).toHaveBeenCalledWith("Delete keyword youtube.com?");
  });

  it("keeps a keyword when delete confirmation is canceled", async () => {
    setupChrome();
    setupDom();
    const { saveSettings } = await loadOptions(baseSettings());
    vi.spyOn(window, "confirm").mockReturnValue(false);

    disclose(0);
    rowAt(0).querySelector<HTMLButtonElement>("button.danger")!.click();

    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(document.querySelectorAll("#kwList li")).toHaveLength(2);
    expect(saveSettings).not.toHaveBeenCalled();
  });

  it("edits the real keyword value via two-click flow", async () => {
    setupChrome();
    setupDom();
    const { saveSettings } = await loadOptions(baseSettings());

    const input = startEditAt(0);
    expect(input.value).toBe("youtube.com");

    input.value = "yt.example";
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));

    await vi.waitFor(() =>
      expect(saveSettings.mock.calls.at(-1)![0].keywords[0]!.value).toBe("yt.example"),
    );
    // Edit ends but the row stays disclosed (value button shows the new value).
    await vi.waitFor(() =>
      expect(rowAt(0).querySelector<HTMLButtonElement>(".keyword-value")!.textContent).toBe(
        "yt.example",
      ),
    );
  });

  it("hides the disclosed row when a click happens outside it", async () => {
    setupChrome();
    setupDom();
    await loadOptions(baseSettings());

    disclose(0);
    expect(rowAt(0).classList.contains("masked")).toBe(false);

    document.querySelector<HTMLElement>("#appVersion")!.click();

    await vi.waitFor(() =>
      expect(rowAt(0).querySelector<HTMLButtonElement>(".keyword-value")!.textContent).toBe(
        "••••••",
      ),
    );
  });

  it("swaps disclosure in a single click when another masked row is clicked", async () => {
    setupChrome();
    setupDom();
    await loadOptions(baseSettings());

    disclose(0);
    expect(rowAt(0).querySelector("input[type='checkbox']")).not.toBeNull();
    expect(rowAt(1).querySelector("input[type='checkbox']")).toBeNull();

    // One click on row 1's masked button → row 0 hides, row 1 discloses.
    rowAt(1).querySelector<HTMLButtonElement>(".keyword-value")!.click();

    await vi.waitFor(() => expect(rowAt(1).querySelector("input[type='checkbox']")).not.toBeNull());
    expect(rowAt(0).querySelector("input[type='checkbox']")).toBeNull();
    expect(rowAt(0).querySelector<HTMLButtonElement>(".keyword-value")!.textContent).toBe("••••••");
    expect(rowAt(1).querySelector<HTMLButtonElement>(".keyword-value")!.textContent).toBe(
      "github.com",
    );
  });

  it("keeps revealed keywords visible while the page remains active", async () => {
    setupChrome();
    setupDom();
    await loadOptions(baseSettings());
    vi.useFakeTimers();

    const toggle = document.querySelector<HTMLButtonElement>("#kwPrivacyToggle")!;
    const keywordValues = () =>
      Array.from(document.querySelectorAll<HTMLButtonElement>("#kwList li .keyword-value")).map(
        (button) => button.textContent,
      );

    toggle.click();
    expect(keywordValues()).toEqual(["youtube.com", "github.com"]);

    vi.advanceTimersByTime(60_000);

    expect(keywordValues()).toEqual(["youtube.com", "github.com"]);
    expect(toggle.textContent).toBe("Hide keywords");
    expect(toggle.getAttribute("aria-pressed")).toBe("true");
  });

  it("commits a global-visible keyword edit before hiding on window blur", async () => {
    setupChrome();
    setupDom();
    const { saveSettings } = await loadOptions(baseSettings());

    document.querySelector<HTMLButtonElement>("#kwPrivacyToggle")!.click();
    rowAt(0).querySelector<HTMLButtonElement>(".keyword-value")!.click();
    const input = rowAt(0).querySelector<HTMLInputElement>("input[name='keyword-value']")!;
    input.value = "yt.example";

    window.dispatchEvent(new Event("blur"));

    await vi.waitFor(() =>
      expect(saveSettings.mock.calls.at(-1)![0].keywords[0]!.value).toBe("yt.example"),
    );
    await vi.waitFor(() =>
      expect(rowAt(0).querySelector<HTMLButtonElement>(".keyword-value")!.textContent).toBe(
        "••••••",
      ),
    );
  });

  it("hides a disclosed row and commits the pending edit when the window blurs", async () => {
    setupChrome();
    setupDom();
    const { saveSettings } = await loadOptions(baseSettings());

    const input = startEditAt(0);
    input.value = "yt.example";

    window.dispatchEvent(new Event("blur"));

    await vi.waitFor(() =>
      expect(saveSettings.mock.calls.at(-1)![0].keywords[0]!.value).toBe("yt.example"),
    );
    await vi.waitFor(() =>
      expect(rowAt(0).querySelector<HTMLButtonElement>(".keyword-value")!.textContent).toBe(
        "••••••",
      ),
    );
    expect(rowAt(0).querySelector("input[type='checkbox']")).toBeNull();
    expect(rowAt(0).querySelector("button.danger")).toBeNull();
  });

  it("keeps an invalid keyword edit active when clicking outside", async () => {
    setupChrome();
    setupDom();
    const { saveSettings } = await loadOptions(baseSettings());

    const input = startEditAt(0);
    input.value = "github.com";
    input.dispatchEvent(
      new FocusEvent("blur", {
        bubbles: false,
        relatedTarget: document.querySelector("#appVersion"),
      }),
    );
    document.querySelector<HTMLElement>("#appVersion")!.click();

    await vi.waitFor(() =>
      expect(document.querySelector("#kwError")!.textContent).toBe(
        "Keyword must be 1-200 characters.",
      ),
    );
    expect(rowAt(0).querySelector<HTMLInputElement>("input[name='keyword-value']")!.value).toBe(
      "github.com",
    );
    expect(rowAt(0).querySelector("input[type='checkbox']")).not.toBeNull();
    expect(rowAt(0).querySelector("button.danger")).not.toBeNull();
    expect(saveSettings).not.toHaveBeenCalled();
  });

  it("shows validation feedback for whitespace-only keyword submissions", async () => {
    setupChrome();
    setupDom();
    const { saveSettings } = await loadOptions(baseSettings());
    const input = document.querySelector<HTMLInputElement>("#kwInput")!;
    const form = document.querySelector<HTMLFormElement>("#kwForm")!;

    input.value = "   ";
    form.dispatchEvent(new SubmitEvent("submit", { bubbles: true, cancelable: true }));

    await vi.waitFor(() =>
      expect(document.querySelector("#kwError")!.textContent).toBe(
        "Keyword must be 1-200 characters.",
      ),
    );
    expect(input.getAttribute("aria-invalid")).toBe("true");
    expect(saveSettings).not.toHaveBeenCalled();
  });

  it("commits a keyword edit when Enter is pressed", async () => {
    setupChrome();
    setupDom();
    const { saveSettings } = await loadOptions(baseSettings());

    const input = startEditAt(0);
    input.value = "gitlab.com";
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));

    await vi.waitFor(() =>
      expect(saveSettings.mock.calls.at(-1)![0].keywords[0]!.value).toBe("gitlab.com"),
    );
  });

  it("adds a new keyword from the form and rejects duplicates", async () => {
    setupChrome();
    setupDom();
    const { saveSettings } = await loadOptions(baseSettings());
    const input = document.querySelector<HTMLInputElement>("#kwInput")!;
    const form = document.querySelector<HTMLFormElement>("#kwForm")!;

    input.value = "twitter.com";
    form.dispatchEvent(new SubmitEvent("submit", { bubbles: true, cancelable: true }));

    await vi.waitFor(() => expect(document.querySelectorAll("#kwList li")).toHaveLength(3));
    expect(document.querySelector("#activeKwCount")!.textContent).toBe("3");

    input.value = "YOUTUBE.com";
    form.dispatchEvent(new SubmitEvent("submit", { bubbles: true, cancelable: true }));

    await vi.waitFor(() =>
      expect(document.querySelector("#saveStatusText")!.textContent).toBe(
        "Keyword already exists.",
      ),
    );
    expect(input.getAttribute("aria-invalid")).toBe("true");
    expect(input.getAttribute("aria-errormessage")).toBe("kwError");
    expect(document.querySelector("#kwError")!.textContent).toBe("Keyword already exists.");
    expect(saveSettings).toHaveBeenCalledTimes(1);
  });

  it("clears keyword input errors after a valid keyword is added", async () => {
    setupChrome();
    setupDom();
    await loadOptions(baseSettings());
    const input = document.querySelector<HTMLInputElement>("#kwInput")!;
    const form = document.querySelector<HTMLFormElement>("#kwForm")!;

    input.value = "YOUTUBE.com";
    form.dispatchEvent(new SubmitEvent("submit", { bubbles: true, cancelable: true }));
    await vi.waitFor(() =>
      expect(document.querySelector("#kwError")!.textContent).toBe("Keyword already exists."),
    );

    input.value = "twitter.com";
    form.dispatchEvent(new SubmitEvent("submit", { bubbles: true, cancelable: true }));

    await vi.waitFor(() => expect(input.getAttribute("aria-invalid")).toBe("false"));
    expect(document.querySelector("#kwError")!.textContent).toBe("");
  });

  it("announces invalid keyword edits through the shared keyword error", async () => {
    setupChrome();
    setupDom();
    const { saveSettings } = await loadOptions(baseSettings());

    const input = startEditAt(0);
    input.value = "github.com"; // duplicate of row 1
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));

    await vi.waitFor(() =>
      expect(document.querySelector("#kwError")!.textContent).toBe(
        "Keyword must be 1-200 characters.",
      ),
    );
    expect(input.getAttribute("aria-invalid")).toBe("true");
    expect(input.getAttribute("aria-errormessage")).toBe("kwError");
    expect(saveSettings).not.toHaveBeenCalled();
  });

  it("rerenders cleanup inputs after sanitized values are saved", async () => {
    setupChrome();
    setupDom();
    const { saveSettings } = await loadOptions(baseSettings());
    const intervalHours = document.querySelector<HTMLInputElement>("#intervalHours")!;

    intervalHours.value = "0";
    intervalHours.dispatchEvent(new Event("change", { bubbles: true }));

    await vi.waitFor(() => expect(intervalHours.value).toBe("1"));
    expect(saveSettings.mock.calls[0]![0].cleanup.intervalHours).toBe(1);
  });

  it("sends the all-history scope only after the user confirms it", async () => {
    setupChrome();
    setupDom();
    const initial = baseSettings();
    await loadOptions({ ...initial, cleanup: { ...initial.cleanup, scope: "all" } });
    const button = document.querySelector<HTMLButtonElement>("#cleanNow")!;

    button.click();
    expect(chrome.runtime.sendMessage).not.toHaveBeenCalled();
    expect(button.textContent).toBe("Click again to confirm");
    button.click();

    expect(chrome.runtime.sendMessage).toHaveBeenCalledWith({
      type: "histsieve.cleanNow",
      expected: { scope: "all" },
    });
  });

  it("does not use a new age until the button displays it", async () => {
    setupChrome();
    setupDom();
    const { saveSettings } = await loadOptions(baseSettings());
    let finishSave: () => void = () => {};
    saveSettings.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          finishSave = resolve;
        }),
    );
    const days = document.querySelector<HTMLInputElement>("#olderThanDays")!;
    const button = document.querySelector<HTMLButtonElement>("#cleanNow")!;
    days.value = "7";
    days.dispatchEvent(new Event("change", { bubbles: true }));
    expect(button.textContent).toBe("Delete history older than 30 days");

    button.click();
    finishSave();

    expect(chrome.runtime.sendMessage).not.toHaveBeenCalled();
    expect(button.textContent).toBe("Cleanup settings changed. Review them and try again.");
  });

  it("clamps cleanup number inputs to their supported maximums", async () => {
    setupChrome();
    setupDom();
    const { saveSettings } = await loadOptions(baseSettings());
    const intervalHours = document.querySelector<HTMLInputElement>("#intervalHours")!;
    const olderThanDays = document.querySelector<HTMLInputElement>("#olderThanDays")!;

    intervalHours.value = "999999";
    intervalHours.dispatchEvent(new Event("change", { bubbles: true }));
    await vi.waitFor(() => expect(intervalHours.value).toBe("720"));
    expect(saveSettings.mock.calls.at(-1)![0].cleanup.intervalHours).toBe(720);

    olderThanDays.value = "999999";
    olderThanDays.dispatchEvent(new Event("change", { bubbles: true }));
    await vi.waitFor(() => expect(olderThanDays.value).toBe("3650"));
    expect(saveSettings.mock.calls.at(-1)![0].cleanup.olderThanDays).toBe(3650);
  });

  it("rerenders when another extension context changes settings", async () => {
    setupChrome();
    setupDom();
    const initial = baseSettings();
    const { emitStorageChange } = await loadOptions(initial);

    emitStorageChange({
      ...initial,
      keywords: [{ id: "github", value: "github.com", enabled: false }],
    });

    await vi.waitFor(() => expect(document.querySelectorAll("#kwList li")).toHaveLength(1));
    expect(document.querySelector("#activeKwCount")!.textContent).toBe("0");
    expect(document.querySelector("#kwList li")!.classList.contains("disabled")).toBe(true);
  });

  it("shows import errors without saving invalid or empty files", async () => {
    setupChrome();
    setupDom();
    const { saveSettings } = await loadOptions(baseSettings());
    const fileInput = document.querySelector<HTMLInputElement>("#kwImportFile")!;

    Object.defineProperty(fileInput, "files", {
      value: [{ text: async () => "not-json" }],
      configurable: true,
    });
    fileInput.dispatchEvent(new Event("change", { bubbles: true }));

    await vi.waitFor(() =>
      expect(document.querySelector("#saveStatusText")!.textContent).toBe(
        "Import failed: invalid file format.",
      ),
    );

    Object.defineProperty(fileInput, "files", {
      value: [
        {
          text: async () =>
            JSON.stringify({ type: "histsieve.keywords", version: 1, keywords: [] }),
        },
      ],
      configurable: true,
    });
    fileInput.dispatchEvent(new Event("change", { bubbles: true }));

    await vi.waitFor(() =>
      expect(document.querySelector("#saveStatusText")!.textContent).toBe(
        "No valid keywords found in file.",
      ),
    );
    expect(saveSettings).not.toHaveBeenCalled();
  });

  it("merges imported keywords into the existing list", async () => {
    setupChrome();
    setupDom();
    const { saveSettings } = await loadOptions(baseSettings());
    stubImportMode("merge");

    setImportFile(
      exportFile([
        { value: "reddit.com", enabled: true },
        { value: "youtube.com", enabled: true },
      ]),
    );

    await vi.waitFor(() => expect(document.querySelectorAll("#kwList li")).toHaveLength(3));
    expect(saveSettings.mock.calls[0]![0].keywords.map((k: { value: string }) => k.value)).toEqual([
      "youtube.com",
      "github.com",
      "reddit.com",
    ]);
    // one new keyword added, one duplicate skipped
    expect(document.querySelector("#saveStatusText")!.textContent).toBe("Imported 1, skipped 1.");
  });

  it("imports directly without asking for a mode when the list is empty", async () => {
    setupChrome();
    setupDom();
    const initial = { ...baseSettings(), keywords: [] };
    const { saveSettings } = await loadOptions(initial);
    const empty = document.querySelector("#kwEmpty")!;
    expect(empty.classList.contains("hidden")).toBe(false);
    const dialog = document.querySelector<HTMLDialogElement>("#importModeDialog")!;
    const showModal = vi.fn(() => {
      dialog.returnValue = "merge";
      dialog.dispatchEvent(new Event("close"));
    });
    dialog.showModal = showModal;
    const prompt = vi.spyOn(window, "prompt").mockReturnValue("merge");

    setImportFile(
      exportFile([
        { value: "reddit.com", enabled: true },
        { value: "REDDIT.com", enabled: false },
        { value: "mastodon.social", enabled: false },
      ]),
    );

    await vi.waitFor(() => expect(document.querySelectorAll("#kwList li")).toHaveLength(2));
    expect(empty.classList.contains("hidden")).toBe(true);
    expect(showModal).not.toHaveBeenCalled();
    expect(prompt).not.toHaveBeenCalled();
    expect(saveSettings.mock.calls[0]![0].keywords.map((k: { value: string }) => k.value)).toEqual([
      "reddit.com",
      "mastodon.social",
    ]);
    expect(document.querySelector("#saveStatusText")!.textContent).toBe("Imported 2 keywords.");
  });

  it("replaces the whole keyword list when replace mode is chosen", async () => {
    setupChrome();
    setupDom();
    const { saveSettings } = await loadOptions(baseSettings());
    stubImportMode("replace");

    setImportFile(exportFile([{ value: "reddit.com", enabled: false }]));

    await vi.waitFor(() => expect(document.querySelectorAll("#kwList li")).toHaveLength(1));
    expect(saveSettings.mock.calls[0]![0].keywords.map((k: { value: string }) => k.value)).toEqual([
      "reddit.com",
    ]);
    expect(document.querySelector("#saveStatusText")!.textContent).toBe(
      "Replaced with 1 keywords.",
    );
  });

  it("dedupes imported keywords when replace mode is chosen", async () => {
    setupChrome();
    setupDom();
    const { saveSettings } = await loadOptions(baseSettings());
    stubImportMode("replace");

    setImportFile(
      exportFile([
        { value: "reddit.com", enabled: false },
        { value: "REDDIT.com", enabled: true },
      ]),
    );

    await vi.waitFor(() => expect(document.querySelectorAll("#kwList li")).toHaveLength(1));
    expect(saveSettings.mock.calls[0]![0].keywords.map((k: { value: string }) => k.value)).toEqual([
      "reddit.com",
    ]);
    expect(document.querySelector("#saveStatusText")!.textContent).toBe(
      "Replaced with 1 keywords.",
    );
  });

  it("exports the current keywords as a downloadable JSON file", async () => {
    setupChrome();
    setupDom();
    await loadOptions(baseSettings());

    const createObjectURL = vi.fn((_blob: Blob) => "blob:fake");
    const revokeObjectURL = vi.fn();
    vi.stubGlobal("URL", { createObjectURL, revokeObjectURL });
    let downloadName = "";
    const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (
      this: HTMLAnchorElement,
    ) {
      downloadName = this.download;
    });

    document.querySelector<HTMLButtonElement>("#kwExport")!.click();

    // exportKeywords payload content is covered by settings.test.ts; here we
    // verify the download wiring: blob built, anchor clicked, object URL freed.
    expect(createObjectURL).toHaveBeenCalledOnce();
    const blob = createObjectURL.mock.calls[0]![0];
    expect(blob.type).toBe("application/json");
    expect(blob.size).toBeGreaterThan(0);
    expect(click).toHaveBeenCalledOnce();
    expect(downloadName).toMatch(/^histsieve-keywords-\d{8}\.json$/);
    expect(revokeObjectURL).toHaveBeenCalledWith("blob:fake");
  });
});
