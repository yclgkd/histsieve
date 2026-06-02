import type { Settings } from "@/core/types";
import { loadSettings, onSettingsChanged, saveSettings } from "@/platform/chrome";
import { attachCleanButton, type CleanButtonHandle } from "@/ui/shared/clean-button";
import { formatTimestamp } from "@/ui/shared/format";
import { applyI18n, getUILocale, t } from "@/ui/shared/i18n";

const $ = <T extends Element>(sel: string): T => {
  const el = document.querySelector<T>(sel);
  if (!el) throw new Error(`missing element: ${sel}`);
  return el;
};

let settings: Settings;

function render(): void {
  $<HTMLInputElement>("#enabled").checked = settings.enabled;
  $<HTMLSpanElement>("#kwCount").textContent = String(
    settings.keywords.filter((k) => k.enabled).length,
  );
  $<HTMLSpanElement>("#lastClean").textContent = formatTimestamp(
    settings.lastCleanAt,
    getUILocale(),
    t("popupNever"),
  );
}

async function init(): Promise<void> {
  applyI18n();
  settings = await loadSettings();
  render();

  $<HTMLInputElement>("#enabled").addEventListener("change", async (e) => {
    const previous = settings;
    settings = { ...settings, enabled: (e.target as HTMLInputElement).checked };
    render();
    cleanBtn.refresh();
    try {
      await saveSettings(settings);
    } catch (err) {
      console.warn("[histsieve] save settings failed", err);
      settings = previous;
      render();
      cleanBtn.refresh();
    }
  });

  const cleanBtn: CleanButtonHandle = attachCleanButton({
    button: $<HTMLButtonElement>("#cleanNow"),
    getSettings: () => settings,
    runCleanup: async () => {
      const response = await chrome.runtime.sendMessage({ type: "histsieve.cleanNow" });
      return { ok: Boolean(response?.ok), truncated: Boolean(response?.sweepTruncated) };
    },
  });

  $<HTMLButtonElement>("#openOptions").addEventListener("click", () => {
    chrome.runtime.openOptionsPage();
  });

  onSettingsChanged((next) => {
    settings = next;
    render();
    cleanBtn.refresh();
  });
}

void init();
