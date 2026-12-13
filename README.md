# HistSieve

HistSieve is a Chrome extension for cleaning browser history from rules you control.

![HistSieve settings page](./store-assets/screenshot-readme-1280x800.png)

## Features

- Delete matching history entries immediately after a visit.
- Match active keywords against the page URL and title, case-insensitively.
- Enable or disable individual keyword rules without deleting them.
- Search across all keyword rules when the list exceeds 50 entries.
- Run cleanup manually from the toolbar popup or the settings page.
- Run scheduled cleanup by interval.
- Run cleanup when Chrome starts.
- Delete either all history or entries older than a configured number of days.
- Import and export keyword rules as JSON.
- English and Simplified Chinese UI.
- Automatic light and dark theme that follows the system setting.

## Privacy Model

HistSieve processes browser history locally in Chrome. It does not send browsing
history, keywords, settings, or cleanup results to any server.

Keyword rules and cleanup settings are stored with `chrome.storage.local`.

See [PRIVACY.md](./PRIVACY.md) for the full privacy statement.

## Permissions

- `history`: read and delete browser history entries according to the user's rules.
- `alarms`: schedule recurring cleanup.
- `storage`: save settings and keyword rules locally.
- `tabs`: read tab URLs and titles locally so title-only keyword matches can be removed.

HistSieve does not request host permissions.

## Local Development

Requires Node.js 24 LTS and pnpm 10. If pnpm is missing, run `npm install --global pnpm@10`.

```bash
pnpm install
pnpm dev          # build with watch mode for local Chrome reloads
pnpm test
pnpm typecheck
pnpm build
```

Load the extension from `dist` in `chrome://extensions` with Developer Mode enabled.

## Release Build

```bash
pnpm assets:store
pnpm build:release
```

`pnpm assets:store` renders product screenshots with local Chrome and uses macOS
`sips` for icon PNGs. Set `CHROME_PATH` if Chrome is not installed in the default
location.

The upload package is generated under `release/`.

## Manual Test Checklist

1. Build the extension with `pnpm build`.
2. Load `dist` as an unpacked extension in Chrome.
3. Open the options page and add a keyword such as `example.com`.
4. Visit a matching URL and confirm it is removed from Chrome history.
5. Use the popup or options page to run cleanup manually.
6. Toggle scheduled cleanup and confirm settings persist after reopening Chrome.
7. Export keywords, remove them, import the file, and confirm the list is restored.
8. With more than 50 rules, check [page navigation](./store-assets/keyword-pagination.png).
   Reveal a rule, switch pages, then return and confirm the rule is hidden again.
9. Search for a keyword on another page. Check that it stays masked until revealed.
   Press Escape in the search field to restore the full list. With 50 or fewer rules,
   confirm that the search field and page controls are hidden.

## License

[MIT](./LICENSE).
