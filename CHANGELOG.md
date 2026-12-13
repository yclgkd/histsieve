# Changelog

## 0.2.3 - 2026-12-13

- Search across all keyword rules, including disabled rules, when the list exceeds 50 entries.
- Keep matching keywords masked until revealed and clear the search when the settings page loses focus.
- Show 50 rules per page and reuse unchanged rows to keep large lists responsive.
- Speed up keyword matching and reduce repeated history reads during cleanup.

## 0.2.2 - 2026-12-08

- Verify the confirmed cleanup scope against saved settings before deleting history.
- Report when matching history entries could not be deleted.
- Resume large keyword sweeps after reaching the scan limit or restarting the background worker.
- Reuse compiled keyword rules and update the cleanup timestamp without rebuilding the keyword list.
- Use descriptive English and Simplified Chinese extension names.
- Update the development toolchain and release workflow to Node.js 24 LTS.

## 0.2.1 - 2026-06-02

- Disable automatic cleanup by default for safer first-run behavior.
- Harden scheduled cleanup, startup cleanup, and last cleanup timestamp handling.
- Improve manual cleanup disabled states and keyword deletion confirmation.
- Validate release packages for required permissions and excluded metadata.
- Improve English description wording for Chrome history search terms.

## 0.2.0 - 2026-05-24

- Hide keyword values by default; reveal individual rules or toggle all visible from the options page.
- Improve keyboard navigation and screen reader labels across the popup and options pages.
- Clarify settings labels and section copy on the options page.
- Speed up cleanup over large browser history.

## 0.1.0 - 2026-05-19

- Add keyword-based real-time browser history cleanup.
- Add scheduled and startup cleanup.
- Add manual cleanup from the popup and options page.
- Add keyword import and export.
- Add English and Simplified Chinese localization.
- Store settings locally in Chrome extension storage.
