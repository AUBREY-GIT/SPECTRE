# SPECTRE — Nyllism Valorant Companion

A desktop Valorant tracker built with Rust + Tauri v2, part of the Nyllism family.

SPECTRE reads the Riot Client already signed in on your PC. Nothing is uploaded, no password is ever handled, and your data stays in one local JSON file.

## What's inside

- **Smooth rounded UI** — rounded panels, fluid hover motion, staggered page and card entrances by default. Turn on **Performance mode** in Settings → Application to disable animations, blur and hover effects for maximum FPS.

- **Multi-game hub** — choose Valorant, Overwatch 2, Fortnite, Rainbow Six Siege, Counter-Strike 2, Dota 2 or League of Legends. Auto-connect detects the game you launch and switches to it, or turn it off and pick manually.
- **Overwatch 2** — competitive ranks by role, hero stats, playtime (OverFast, no key needed)
- **Fortnite** — Battle Royale stats by mode/input plus the live daily item shop (fortnite-api.com; shop needs no key, stats need a free API key)
- **Rainbow Six Siege** — Ranked Flex and Solo/Duo boards, operator stats (Arenyze public API; free key)
- **Counter-Strike 2** — lifetime K/D, headshot %, accuracy, MVPs, weapon kills (Steam Web API; free key)
- **Dota 2** — recent matches, KDA, GPM, rank (OpenDota, no key needed)
- **League of Legends** — local League client: summoner, ranks, recent matches (no key needed)

- **Dashboard** — rank, RR progress, session, recent form, SPECTRE score with S/A/B/C/D grades
- **Match history** — Tracker-style rows with date, score, MVP/placement, rank at the time, performance score, ADR, ACS, HS%
- **Match report** — five tabs: overview, round-by-round kill feed, economy, duel matrix, advanced stats (KAST, damage delta, first bloods, trades, clutches, plants/defuses, attack/defence splits)
- **Live** — agent-select scouting and in-game rosters with ranks, win rates and last-five form
- **Career** — account level/XP, rank by act (with peak), every queue, contracts, weekly missions, restrictions
- **Account** — real store (featured bundle + daily offers), equipped loadout with skins and buddies, friends list
- **Skills** — nine skills derived from round data, each correlated with your actual win rate
- **Crosshair Lab** — build, import and export Valorant share codes with a live preview
- **Lineup Library** — your own setups, saved locally
- **Database** — agents, weapons and maps with real stats and callouts
- **Overlays** — agent-select overlay, post-match card, OBS stream HUD (opens on your largest display)
- **Discord Rich Presence** — shows the page you are on (match history, live match, store, crosshair lab) as a Discord activity, via the Nyllism app. Toggle it in Settings.

## Build

Requirements: Rust, Node 18+, the Tauri CLI, and Windows WebView2.

```bash
cd valorant-tracker-tauri
npm run gen            # optional: regenerate assets.json from valorant-api.com
cargo tauri build
```

Artifacts land in `src-tauri/target/release/` and `src-tauri/target/release/bundle/nsis/`.

## Run

```powershell
.\RUN SPECTRE.bat
```

or run `src-tauri\target\release\valorant-tracker.exe` directly.

## Support & Pro

Everything money-related lives in `src/support.js`. Fill in the `SUPPORT` object:

```js
const SUPPORT = {
  pro:     'https://ko-fi.com/nyllo',   // swap for the Ko-fi shop product once it exists
  kofi:    'https://ko-fi.com/nyllo',
  discord: 'https://discord.gg/nyllism',
  site:    ''                           // no in-app link uses this yet
};
```

Links left empty show a reminder toast instead of opening a dead page, so nothing ships broken.

- The sidebar card can be dismissed; the choice is remembered in `localStorage`.
- SPECTRE is free, local and ad-free by design; ads cannot be served inside a desktop webview anyway (AdSense forbids app use).
- Commercial use of Valorant branding and Riot's APIs needs a licence from Riot — donations and affiliate links are the safer middle ground.

## Licensing

Pro unlocks through a licence key, verified **offline** with Ed25519. Nothing is sent to a server.

```bash
node tools/licence.js init                      # once: creates tools/licence-secret.json
node tools/licence.js mint --email a@b.c        # a lifetime key for a buyer
node tools/licence.js mint --email a@b.c --days 365 --note "Discord name"
node tools/licence.js verify SPX1.xxxx.yyyy     # check a key
```

`init` prints a public key — paste it into `src/licence.js` as `LICENCE_PUBLIC_KEY`. The secret file stays on your machine, is gitignored, and must never be shipped in the installer.

**Workflow for a Ko-fi sale:** buyer pays → Ko-fi emails you the address → run `mint --email` → send the key. The script prints a ready-to-paste message. The buyer enters it under Settings → Support & Pro → Enter key, and the key is stored in their local settings JSON.

Keys look like `SPX1.<payload>.<signature>` and carry `{ tier, email, issued, expires }`. They work on any PC and survive reinstalls as long as the user keeps the string.

What Pro currently unlocks: the **Mono** and **Gold** overlay themes. Everything else in the Pro modal is a roadmap item — don't advertise it as available until it exists.

Because verification is offline, a determined user can patch the JS. For a $5 tool this is the right trade-off: no server, no account, no telemetry. If that stops being acceptable, move verification to a licence server and keep the same key format.

## Notes

- Uses the local client session: store, loadout, friends, MMR, account XP and contracts.
- Premier requires Riot Sign-On (OAuth) and is not exposed by the local client.
- The loadout endpoint returns 404 on some client builds, so skins may be unavailable there.
- SPECTRE is a community tool. Not affiliated with Riot Games.

## Themes & layouts
- Settings > Appearance: five themes (ABA, Spectre, Frost, Ember, Nebula) and four layouts (Dock, Icon rail, Top dock, Compact), applied instantly.
- Window controls (minimize, maximize/restore, close) sit in the top-right corner.

