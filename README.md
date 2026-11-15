# Don't Let YouTube Track You

[![Chrome Web Store](https://img.shields.io/chrome-web-store/v/ngiaafdkahpbemoanahembmikonnngmp?logo=googlechrome&logoColor=white&label=Chrome%20Web%20Store)](https://chromewebstore.google.com/detail/dont-let-youtube-track-yo/ngiaafdkahpbemoanahembmikonnngmp)
[![Firefox Add-ons](https://img.shields.io/amo/v/don-t-let-youtube-track-you?logo=firefox&logoColor=white&label=Firefox%20Add-ons)](https://addons.mozilla.org/en-US/firefox/addon/don-t-let-youtube-track-you/)

**[Privacy policy](https://lynicis.github.io/dont-let-youtube-track-you/privacy/)**

Keep your own YouTube history instead of Google's: private, searchable, exportable, and synced only between the devices you pair.

The extension records the YouTube pages you open into a SQLite database inside your browser, shows them in a popup, and exports them as JSON or CSV. No Google account, no Google API, no analytics.

## Install

- **Chrome, Brave, Edge, Arc, Opera, Vivaldi** — [Chrome Web Store](https://chromewebstore.google.com/detail/dont-let-youtube-track-yo/ngiaafdkahpbemoanahembmikonnngmp)
- **Firefox 140 or later** — [Firefox Add-ons](https://addons.mozilla.org/en-US/firefox/addon/don-t-let-youtube-track-you/)

Open YouTube, let a video play, then open the extension popup: the visit is in the History tab. Search filters it; Settings has retention, export, import and clear.

## What leaves your browser

Nothing until you pair a second device.

- History lives in the extension's own SQLite database (OPFS on Chrome, IndexedDB on Firefox). There is no server in the middle.
- Exports are local files you choose the destination for.
- Sync is opt-in. You create a sync group, get a 6-character code, and enter it on another device. The code is the only credential: anyone who has it can read your synced history.
- Before upload, these fields are encrypted with AES-256-GCM: `url`, `title`, `channel_name`, `channel_id`, `search_query`, `thumbnail_url`. The key is derived from the pairing code with PBKDF2-SHA-256 (100,000 iterations) and is never stored or uploaded.
- These fields are stored unencrypted: `page_type`, `visited_at`, `duration_seconds`, `device_id`, `group_id`.

The database is protected by encryption, not by access control. The extension bundles a public Supabase anon key and permissive row-level-security policies, so anyone who extracts that key can fetch rows. What they get is the encrypted JSON blobs plus the metadata listed above. If the metadata itself matters to you, build from source against your own Supabase project.

Sync runs every minute while a group is paired. YouTube still logs your views on its own servers when you are signed in; this extension gives you a copy you control, it does not stop Google from keeping theirs.

## Why not just use YouTube's history?

| | This extension | YouTube watch history |
|---|---|---|
| Where it lives | SQLite file in your browser | Your Google account |
| Account required | None | Google account |
| Export | JSON or CSV, any time | Google Takeout |
| Cross-device | Encrypted, between devices you pair | Tied to your account |
| Source | MIT, auditable | Closed |

Not for you if you want to stop YouTube's server-side logging, need Safari or a mobile app, or want to import the history already sitting in your Google account. There is no Takeout importer.

## What it records

- YouTube pages: video, search, channel, shorts, playlist and home. Any other path on the site is stored with the page type `other`.
- Per-visit duration, recorded when you navigate away or close the tab.
- Retention is configurable, 90 days by default; `0` keeps everything.
- JSON and CSV export, JSON import (the export format, not Takeout).

## Sync across devices

1. Open the popup, go to **Devices**, click **Create Sync Group**.
2. Copy the 6-character code, then enter it under **Join Group** on your other device.
3. Both devices now push and pull every minute.

The free tier allows up to 3 paired devices. A Pro Sync licence from LemonSqueezy raises that limit; nothing else is gated.

## Build from source

Requires **Bun 1.2 or later** and **Node.js 22 or later** (Bun runs the scripts; `wxt` and `tsc` are Node CLIs).

```bash
bun install
bun run build          # .output/chrome-mv3
bun run build:firefox  # .output/firefox-mv2
```

Load `.output/chrome-mv3/` through `chrome://extensions` → Developer mode → Load unpacked. Type-check with `bun run compile`, test with `bun test`.

For Firefox, the store version is the normal route. To run a source build, use [web-ext](https://extensionworkshop.com/documentation/develop/getting-started-with-web-ext/) or `bun run dev:firefox`; a permanent install needs Developer Edition or Nightly with `xpinstall.signatures.required = false`, then install the `.xpi`:

```bash
bun run zip:firefox
mv .output/dont-let-youtube-track-you-*-firefox.zip .output/dont-let-youtube-track-you.xpi
```

## Run your own sync backend (optional)

Release builds get their Supabase credentials at build time from CI secrets, so the store versions talk to one hosted project. To keep sync in a project you control, build from source:

1. Create a free project at [supabase.com](https://supabase.com).
2. Install the [Supabase CLI](https://supabase.com/docs/guides/cli/getting-started) (`brew install supabase/tap/supabase` or `npm install -g supabase`).
3. Link it: `supabase login`, then `supabase link --project-ref <your-project-ref>`.
4. Deploy the schema function: `supabase functions deploy setup-schema`. It creates the tables on first connect, using the service role so the extension's anon key never needs DDL access.
5. `cp .env.example .env` and fill in `SUPABASE_URL` and `SUPABASE_ANON_KEY`.
6. Rebuild: `bun run build` or `bun run build:firefox`.

If you would rather apply the schema by hand, run `supabase/migrations/001_initial_schema.sql` in the SQL editor instead of step 4.

## Status and licence

Actively maintained. Version 1.3.5, published to both stores, commits in November 2026. Pre-2.0, so the local schema and sync format can change between releases; export before upgrading. Bug reports and pull requests are welcome in the issue tracker.

[MIT licence](LICENSE). No analytics, no telemetry.
