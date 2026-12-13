# SPECTRE — Nyllism Valorant Companion

A desktop Valorant tracker built with Rust + Tauri v2, part of the Nyllism family.

SPECTRE reads the Riot Client already signed in on your PC. Nothing is uploaded, no password is ever handled, and your data stays in one local JSON file.

## What's inside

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

## Notes

- Uses the local client session: store, loadout, friends, MMR, account XP and contracts.
- Premier requires Riot Sign-On (OAuth) and is not exposed by the local client.
- The loadout endpoint returns 404 on some client builds, so skins may be unavailable there.
- SPECTRE is a community tool. Not affiliated with Riot Games.
