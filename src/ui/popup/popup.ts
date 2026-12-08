import type { Settings } from "@/core/types";
import { observeSettings, saveSettings } from "@/platform/chrome";
import {
  attachCleanButton,
  type CleanButtonHandle,
  requestCleanup,
} from "@/ui/shared/clean-button";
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
}

async function init(): Promise<void> {
  applyI18n();
  let cleanBtn: CleanButtonHandle | undefined;
  await observeSettings(
    (next) => {
      settings = next;
      render();
      cleanBtn?.refresh();
    },
    (lastCleanAt) => {
      $<HTMLSpanElement>("#lastClean").textContent = formatTimestamp(
        lastCleanAt,
        getUILocale(),
        t("popupNever"),
      );
    },
  );

  $<HTMLInputElement>("#enabled").addEventListener("change", async (e) => {
    const previous = settings;
    settings = { ...settings, enabled: (e.target as HTMLInputElement).checked };
    render();
    cleanBtn?.refresh();
    try {
      await saveSettings(settings);
    } catch (err) {
      console.warn("[histsieve] save settings failed", err);
      settings = previous;
      render();
      cleanBtn?.refresh();
    }
  });

  cleanBtn = attachCleanButton({
    button: $<HTMLButtonElement>("#cleanNow"),
    getSettings: () => settings,
    runCleanup: requestCleanup,
  });

  $<HTMLButtonElement>("#openOptions").addEventListener("click", () => {
    chrome.runtime.openOptionsPage();
  });
}

void init();
