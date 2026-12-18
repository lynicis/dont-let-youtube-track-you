# Don't Let YouTube Track You

**Keep your own YouTube history.**

Find a video you watched last week, reopen a search, or export a copy of your history. The extension saves the YouTube pages you visit in your browser and works without a Google account.

**[Add to Chrome](https://chromewebstore.google.com/detail/dont-let-youtube-track-yo/ngiaafdkahpbemoanahembmikonnngmp) · [Add to Firefox](https://addons.mozilla.org/en-US/firefox/addon/don-t-let-youtube-track-you/)**

The Chrome Web Store install also works in Brave, Edge, Arc, Opera, and Vivaldi. Firefox requires version 140 or later. Safari and mobile browsers aren’t supported.

**The extension doesn’t block YouTube’s tracking or change your Google account history.** It gives you a separate copy you control.

## Find and keep what you watched

After installing, open a YouTube video, then click the extension icon. Your visit appears under **History**.

![History preview showing title and URL search above visits grouped by date](mockup/screenshots/02-history-captions.png)

- **Find a past visit.** Search by title or URL. History includes videos, Shorts, searches, channels, playlists, and other YouTube pages, with time spent per visit.
- **Take your history with you.** Export to CSV for a spreadsheet or JSON for a backup you can import later. The extension starts recording after installation and can’t import Google Takeout.
- **Choose how long to keep it.** History expires after 90 days by default. In **Settings**, you can choose a different retention period, keep it forever, or clear it.

<details>
<summary>More Chrome and Firefox previews</summary>

| History on YouTube | Sync across browsers |
| --- | --- |
| ![History popup open over a YouTube page, with no devices paired](mockup/screenshots/01-browser-context.png) | ![Chrome and Firefox showing the same example pairing code and device list](mockup/screenshots/03-sync-flow.png) |
| **Local storage and optional sync** | **Retention and backups** |
| ![Visits stay in browser storage by default. Sync encrypts titles and URLs before upload.](mockup/screenshots/04-privacy-encryption.png) | ![Settings showing 90-day retention, JSON and CSV export, and JSON import](mockup/screenshots/05-settings-export.png) |

</details>

## What leaves your browser

Your history stays in a SQLite database in your browser unless you enable sync. The extension doesn’t use the Google API or collect analytics. Exports are local files.

When you create or join a sync group, Supabase stores a copy of your synced history. The extension encrypts URLs, titles, channel names and IDs, search queries, and thumbnail URLs before upload using AES-256-GCM. It derives the key from the six-character pairing code with PBKDF2-SHA-256 (100,000 iterations). The derived key is never stored or uploaded.

**Synced metadata is publicly readable.** The backend lets anyone read the encrypted history rows. Page types, visit times, durations, and IDs in those rows are unencrypted. The backend also stores device names and pairing codes. Anyone with your pairing code can read your synced history. Leave sync off if you want your activity to stay on your device.

[Privacy policy on Firefox Add-ons](https://addons.mozilla.org/en-US/firefox/addon/don-t-let-youtube-track-you/privacy/)

## Sync across devices

1. In the popup, open **Devices** and click **Create Group**.
2. On your other device, enter the six-character code under **Join an Existing Group** and click **Connect**.

Paired devices sync about once a minute. Sync is free for up to three devices. Pro Sync raises that limit; the local history and export features are free.

## Build from source

Requires **Bun 1.2 or later** and **Node.js 22 or later** (Bun runs the scripts; `wxt` and `tsc` are Node CLIs).

```bash
bun install
bun run build          # .output/chrome-mv3
bun run build:firefox  # .output/firefox-mv2
```

In Chrome, open `chrome://extensions`, enable **Developer mode**, and use **Load unpacked** to select `.output/chrome-mv3/`.

For Firefox development, use `bun run dev:firefox` or [web-ext](https://extensionworkshop.com/documentation/develop/getting-started-with-web-ext/). To keep an unsigned source build installed, use Developer Edition or Nightly with `xpinstall.signatures.required` set to `false`, then build and install the `.xpi`:

```bash
bun run zip:firefox
mv .output/dont-let-youtube-track-you-*-firefox.zip .output/dont-let-youtube-track-you.xpi
```

Run `bun run compile` to type-check and `bun test` to run the unit tests.

### Use your own sync backend

Store builds use a hosted Supabase project. Local history works without a Supabase project. For sync on a project you control:

1. Create a [Supabase project](https://supabase.com) and install the [Supabase CLI](https://supabase.com/docs/guides/cli/getting-started).
2. Run `supabase login` and `supabase link --project-ref <your-project-ref>`.
3. Deploy `setup-schema` with `supabase functions deploy setup-schema`; the extension uses it to confirm pairing readiness. To preapply the schema, run the SQL files in [supabase/migrations](supabase/migrations) in order. Deploy `join-pro-sync` as well if you offer Pro Sync.
4. Copy [`.env.example`](.env.example) to `.env` and set `SUPABASE_URL` and `SUPABASE_ANON_KEY`. Use the public `anon` key, never a service-role key.
5. Rebuild the extension for each browser you plan to pair.

Free sync doesn't require Polar server configuration. For Pro Sync, set `POLAR_ORGANIZATION_ID` and `POLAR_YEARLY_BENEFIT_ID` on the `join-pro-sync` backend. Set `POLAR_ENVIRONMENT=sandbox` only for a test backend.

On an existing backend, deploy the updated `join-pro-sync` first, then `setup-schema`, and apply any pending migrations before releasing the extension. Verify PostgREST has refreshed its schema cache and can resolve the new `p_device_secret` pairing RPC argument. Existing pairings keep syncing; installations without a device proof can register a new device ID but cannot update an old registration. Versions v1.3.4 and earlier still need the update for new pairing and remote deletion after the policy cutover.

## Website

The landing page and privacy policy live in [`site/`](site/). To preview them, run `python3 -m http.server 8000 --directory site` and open `http://localhost:8000/` or `http://localhost:8000/privacy/`.

To publish to Cloudflare Pages, authenticate with Wrangler and run `bunx wrangler pages deploy site --project-name dont-let-youtube-track-you --branch master`. Only `site/` is uploaded.

## Contributing

[Report a bug or request a feature](https://github.com/lynicis/dont-let-youtube-track-you/issues). Pull requests are welcome. The storage and sync formats may change before 2.0, so export a JSON backup before upgrading.

Released under the [MIT License](LICENSE).
