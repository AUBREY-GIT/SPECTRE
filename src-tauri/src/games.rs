// SPECTRE multi-game backend.
//
// Real data only. Each game reads either a local client (Valorant, League)
// or a public stats service the player connects in the UI.

use serde_json::{json, Value};
use std::collections::HashMap;
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};

const OW_API: &str = "https://overfast-api.tekrop.fr";
const R6_API: &str = "https://public-api.arenyze.com/r6/api";

type FetchErr = (u16, String);

fn fetch_json(url: &str, headers: &[(&str, String)], timeout_s: u64) -> Result<Value, FetchErr> {
    let client = reqwest::blocking::Client::builder()
        .danger_accept_invalid_certs(true)
        .timeout(Duration::from_secs(timeout_s))
        .build()
        .map_err(|e| (0u16, e.to_string()))?;
    let mut req = client
        .get(url)
        .header("Accept", "application/json")
        .header("User-Agent", "SPECTRE/1.1 (Nyllism)");
    for (k, v) in headers {
        req = req.header(*k, v);
    }
    let resp = req.send().map_err(|e| (0u16, e.to_string()))?;
    let status = resp.status().as_u16();
    let text = resp.text().unwrap_or_default();
    if !(200..300).contains(&status) {
        return Err((status, text.chars().take(300).collect()));
    }
    serde_json::from_str(&text).map_err(|e| (0u16, format!("bad json: {e}")))
}

fn enc(s: &str) -> String {
    let mut out = String::new();
    for b in s.bytes() {
        match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => out.push(b as char),
            _ => out.push_str(&format!("%{:02X}", b)),
        }
    }
    out
}

async fn blocking<T, F>(f: F) -> Result<T, String>
where
    T: Send + 'static,
    F: FnOnce() -> Result<T, String> + Send + 'static,
{
    tauri::async_runtime::spawn_blocking(f)
        .await
        .map_err(|e| e.to_string())?
}

/* ═══════════════════ game detection ═══════════════════ */

#[tauri::command]
pub async fn detect_games() -> Vec<String> {
    tauri::async_runtime::spawn_blocking(running_games)
        .await
        .unwrap_or_default()
}

#[cfg(target_os = "windows")]
fn running_games() -> Vec<String> {
    use std::os::windows::process::CommandExt;
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    let out = std::process::Command::new("tasklist")
        .args(["/FO", "CSV", "/NH"])
        .creation_flags(CREATE_NO_WINDOW)
        .output();
    let text = match out {
        Ok(o) => String::from_utf8_lossy(&o.stdout).to_string(),
        Err(_) => return vec![],
    };
    let mut found = std::collections::HashSet::new();
    for line in text.lines() {
        let exe = line
            .split(',')
            .next()
            .unwrap_or("")
            .trim()
            .trim_matches('"')
            .to_lowercase();
        if exe.is_empty() {
            continue;
        }
        if exe == "valorant-win64-shipping.exe" || exe == "valorant.exe" {
            found.insert("valorant");
        } else if exe == "overwatch.exe" {
            found.insert("overwatch");
        } else if exe.starts_with("fortniteclient-win64-shipping") {
            found.insert("fortnite");
        } else if exe == "rainbowsix.exe" || exe == "rainbowsix_dx11.exe" {
            found.insert("r6");
        } else if exe == "cs2.exe" {
            found.insert("cs2");
        } else if exe == "dota2.exe" {
            found.insert("dota");
        } else if exe == "leagueclientux.exe" || exe == "league of legends.exe" {
            found.insert("lol");
        }
    }
    ["valorant", "overwatch", "fortnite", "r6", "cs2", "dota", "lol"]
        .iter()
        .filter(|g| found.contains(**g))
        .map(|g| g.to_string())
        .collect()
}

#[cfg(not(target_os = "windows"))]
fn running_games() -> Vec<String> {
    vec![]
}

/* ═══════════════════ shared cache helper ═══════════════════ */

fn cached_map(
    cell: &'static OnceLock<Mutex<Option<(Instant, HashMap<String, Value>)>>>,
    ttl_secs: u64,
    build: impl FnOnce() -> HashMap<String, Value>,
) -> HashMap<String, Value> {
    if let Ok(g) = cell.get_or_init(|| Mutex::new(None)).lock() {
        if let Some((at, map)) = g.as_ref() {
            if at.elapsed().as_secs() < ttl_secs {
                return map.clone();
            }
        }
    }
    let map = build();
    if !map.is_empty() {
        if let Ok(mut g) = cell.get_or_init(|| Mutex::new(None)).lock() {
            *g = Some((Instant::now(), map.clone()));
        }
    }
    map
}

/* ═══════════════════ OVERWATCH 2 (OverFast) ═══════════════════ */

static OW_HERO_CACHE: OnceLock<Mutex<Option<(Instant, HashMap<String, Value>)>>> = OnceLock::new();

fn ow_heroes() -> HashMap<String, Value> {
    cached_map(&OW_HERO_CACHE, 6 * 3600, || {
        let mut map = HashMap::new();
        if let Ok(v) = fetch_json(&format!("{OW_API}/heroes"), &[], 15) {
            if let Some(arr) = v.as_array() {
                for h in arr {
                    let key = h.get("key").and_then(|x| x.as_str()).unwrap_or("").to_string();
                    if key.is_empty() {
                        continue;
                    }
                    map.insert(
                        key,
                        json!({
                            "name": h.get("name").cloned().unwrap_or(json!("")),
                            "role": h.get("role").cloned().unwrap_or(json!("")),
                            "portrait": h.get("portrait").cloned().unwrap_or(json!(""))
                        }),
                    );
                }
            }
        }
        map
    })
}

fn ow_error(status: u16, body: &str) -> String {
    match status {
        404 => "Overwatch player not found. Search again.".to_string(),
        422 => "That Overwatch player link is invalid.".to_string(),
        429 => "OverFast is rate-limiting right now. Wait a minute and try again.".to_string(),
        0 => "Could not reach the Overwatch career service (OverFast). Check your connection.".to_string(),
        _ => format!(
            "OverFast returned HTTP {status}: {}",
            body.chars().take(120).collect::<String>()
        ),
    }
}

fn ow_search_blocking(name: &str) -> Result<Value, String> {
    let q = name.trim();
    if q.is_empty() {
        return Err("Enter a BattleTag or player name.".into());
    }
    let url = format!("{OW_API}/players?name={}&limit=8", enc(q));
    let v = fetch_json(&url, &[], 15).map_err(|(s, b)| ow_error(s, &b))?;
    let items: Vec<Value> = v
        .get("results")
        .and_then(|r| r.as_array())
        .map(|arr| {
            arr.iter()
                .map(|r| {
                    json!({
                        "playerId": r.get("player_id").cloned().unwrap_or(Value::Null),
                        "name": r.get("name").cloned().unwrap_or(json!("")),
                        "avatar": r.get("avatar").cloned().unwrap_or(json!("")),
                        "title": r.get("title").cloned().unwrap_or(json!("")),
                        "isPublic": r.get("is_public").cloned().unwrap_or(json!(true)),
                        "lastUpdated": r.get("last_updated_at").cloned().unwrap_or(json!(0))
                    })
                })
                .collect()
        })
        .unwrap_or_default();
    Ok(json!({ "results": items }))
}

#[tauri::command]
pub async fn ow_search(name: String) -> Result<Value, String> {
    blocking(move || ow_search_blocking(&name)).await
}

fn ow_profile_blocking(player_id: &str) -> Result<Value, String> {
    let pid = player_id.trim();
    if pid.is_empty() {
        return Err("No Overwatch player selected.".into());
    }
    let summary = fetch_json(&format!("{OW_API}/players/{pid}/summary"), &[], 15)
        .map_err(|(s, b)| ow_error(s, &b))?;

    // Ranks: PC first, console when PC has no ranked role.
    let has_role = |base: Option<&Value>| -> bool {
        base.and_then(|v| v.as_object())
            .map(|o| ["tank", "damage", "support", "open"].iter().any(|k| o.get(*k).map(|x| x.is_object()).unwrap_or(false)))
            .unwrap_or(false)
    };
    let pc = summary.pointer("/competitive/pc");
    let console = summary.pointer("/competitive/console");
    let comp = if has_role(pc) { pc } else if has_role(console) { console } else { pc.or(console) };
    let mut ranks: Vec<Value> = vec![];
    if let Some(obj) = comp.and_then(|v| v.as_object()) {
        for role in ["tank", "damage", "support", "open"] {
            if let Some(r) = obj.get(role).filter(|v| v.is_object()) {
                ranks.push(json!({
                    "role": match role { "tank" => "Tank", "damage" => "Damage", "support" => "Support", _ => "Open Queue" },
                    "division": r.get("division").cloned().unwrap_or(Value::Null),
                    "tier": r.get("tier").cloned().unwrap_or(Value::Null),
                    "roleIcon": r.get("role_icon").cloned().unwrap_or(json!("")),
                    "rankIcon": r.get("rank_icon").cloned().unwrap_or(json!("")),
                    "tierIcon": r.get("tier_icon").cloned().unwrap_or(json!(""))
                }));
            }
        }
    }
    let season = summary
        .pointer("/competitive/pc/season")
        .or_else(|| summary.pointer("/competitive/console/season"))
        .cloned()
        .unwrap_or(Value::Null);

    // Competitive summary first, quickplay as fallback when unranked / no comp games.
    let mut mode = "competitive";
    let mut stats = fetch_json(
        &format!("{OW_API}/players/{pid}/stats/summary?gamemode=competitive&platform=pc"),
        &[],
        20,
    )
    .ok();
    let has_games = stats
        .as_ref()
        .map(|v| v.pointer("/general/games_played").and_then(|g| g.as_u64()).unwrap_or(0) > 0)
        .unwrap_or(false);
    if !has_games {
        if let Ok(v) = fetch_json(
            &format!("{OW_API}/players/{pid}/stats/summary?gamemode=quickplay&platform=pc"),
            &[],
            20,
        ) {
            stats = Some(v);
            mode = "quickplay";
        }
    }

    let heroes_map = ow_heroes();
    let mut heroes: Vec<Value> = vec![];
    if let Some(hv) = stats.as_ref().and_then(|s| s.get("heroes")).and_then(|h| h.as_object()) {
        for (key, h) in hv {
            let tp = h.get("time_played").and_then(|v| v.as_f64()).unwrap_or(0.0);
            if tp <= 0.0 {
                continue;
            }
            let info = heroes_map.get(key);
            heroes.push(json!({
                "key": key,
                "name": info.and_then(|i| i.get("name")).cloned().unwrap_or(json!(key)),
                "role": info.and_then(|i| i.get("role")).cloned().unwrap_or(json!("")),
                "portrait": info.and_then(|i| i.get("portrait")).cloned().unwrap_or(json!("")),
                "gamesPlayed": h.get("games_played").cloned().unwrap_or(json!(0)),
                "gamesWon": h.get("games_won").cloned().unwrap_or(json!(0)),
                "timePlayed": tp,
                "winrate": h.get("winrate").cloned().unwrap_or(json!(0)),
                "kda": h.get("kda").cloned().unwrap_or(json!(0)),
                "total": h.get("total").cloned().unwrap_or(json!({})),
                "average": h.get("average").cloned().unwrap_or(json!({}))
            }));
        }
        heroes.sort_by(|a, b| {
            b["timePlayed"]
                .as_f64()
                .unwrap_or(0.0)
                .partial_cmp(&a["timePlayed"].as_f64().unwrap_or(0.0))
                .unwrap_or(std::cmp::Ordering::Equal)
        });
        heroes.truncate(12);
    }

    Ok(json!({
        "player": {
            "id": pid,
            "name": summary.get("username").cloned().unwrap_or(json!("")),
            "avatar": summary.get("avatar").cloned().unwrap_or(json!("")),
            "namecard": summary.get("namecard").cloned().unwrap_or(json!("")),
            "title": summary.get("title").cloned().unwrap_or(json!("")),
            "endorsement": summary.pointer("/endorsement/level").cloned().unwrap_or(json!(0)),
            "lastUpdated": summary.get("last_updated_at").cloned().unwrap_or(json!(0))
        },
        "ranks": ranks,
        "season": season,
        "mode": mode,
        "general": stats.as_ref().and_then(|s| s.get("general")).cloned().unwrap_or(Value::Null),
        "roles": stats.as_ref().and_then(|s| s.get("roles")).cloned().unwrap_or(Value::Null),
        "heroes": heroes,
        "source": "OverFast - public Overwatch career profile"
    }))
}

#[tauri::command]
pub async fn ow_profile(player_id: String) -> Result<Value, String> {
    blocking(move || ow_profile_blocking(&player_id)).await
}

/* ═══════════════════ FORTNITE (fortnite-api.com) ═══════════════════ */

fn fortnite_profile_blocking(name: &str, key: &str) -> Result<Value, String> {
    let name = name.trim();
    if name.is_empty() {
        return Err("Enter your Epic display name.".into());
    }
    if key.trim().is_empty() {
        return Err("Add a Fortnite API key in Connections first (free at fortnite-api.com).".into());
    }
    let url = format!("https://fortnite-api.com/v2/stats/br/v2?name={}&image=all", enc(name));
    let v = fetch_json(&url, &[("Authorization", key.trim().to_string())], 20).map_err(|(s, body)| match s {
        401 | 403 => "Fortnite API key is missing or invalid. Check it in Connections.".to_string(),
        404 => "Epic player not found. Check the exact display name.".to_string(),
        429 => "fortnite-api.com is rate-limiting. Try again shortly.".to_string(),
        0 => "Could not reach fortnite-api.com. Check your connection.".to_string(),
        _ => format!(
            "fortnite-api.com returned HTTP {s}: {}",
            body.chars().take(120).collect::<String>()
        ),
    })?;
    let data = v.get("data").cloned().unwrap_or(Value::Null);
    if data.is_null() {
        let msg = v
            .get("error")
            .and_then(|e| e.as_str())
            .unwrap_or("No Fortnite stats returned.");
        return Err(msg.to_string());
    }
    let overall = data.pointer("/stats/all/overall").cloned().unwrap_or(Value::Null);
    if overall.is_null() {
        return Err("This Epic account has no Battle Royale stats (or they are private).".into());
    }
    let mut modes: Vec<Value> = vec![];
    if let Some(all) = data.pointer("/stats/all").and_then(|x| x.as_object()) {
        for (k, val) in all {
            if k != "overall" && val.is_object() {
                modes.push(json!({ "name": k, "stats": val }));
            }
        }
    }
    let mut inputs: Vec<Value> = vec![];
    if let Some(st) = data.get("stats").and_then(|x| x.as_object()) {
        for (k, val) in st {
            if k != "all" {
                if let Some(o) = val.get("overall") {
                    if o.is_object() {
                        inputs.push(json!({ "name": k, "stats": o }));
                    }
                }
            }
        }
    }
    Ok(json!({
        "player": {
            "name": data.pointer("/account/name").cloned().unwrap_or(json!(name)),
            "id": data.pointer("/account/id").cloned().unwrap_or(json!("")),
            "image": data.get("image").cloned().unwrap_or(json!("")),
            "battlePassLevel": data.pointer("/battlePass/level").cloned().unwrap_or(json!(0)),
            "battlePassProgress": data.pointer("/battlePass/progress").cloned().unwrap_or(json!(0))
        },
        "overall": overall,
        "modes": modes,
        "inputs": inputs,
        "source": "fortnite-api.com"
    }))
}

#[tauri::command]
pub async fn fortnite_profile(name: String, key: String) -> Result<Value, String> {
    blocking(move || fortnite_profile_blocking(&name, &key)).await
}

fn fortnite_shop_blocking() -> Result<Value, String> {
    let v = fetch_json("https://fortnite-api.com/v2/shop", &[], 25)
        .map_err(|(s, _)| match s {
            0 => "Could not reach fortnite-api.com. Check your connection.".to_string(),
            _ => format!("Fortnite shop returned HTTP {s}."),
        })?;
    let entries = v
        .pointer("/data/entries")
        .and_then(|x| x.as_array())
        .cloned()
        .unwrap_or_default();
    let mut items: Vec<Value> = vec![];
    for e in &entries {
        if items.len() >= 48 {
            break;
        }
        let price = e.get("finalPrice").cloned().unwrap_or(json!(0));
        let regular = e.get("regularPrice").cloned().unwrap_or(json!(0));
        // The shop API moved from `items` to `brItems`; accept both shapes.
        let entry_items = e
            .get("brItems")
            .or_else(|| e.get("items"))
            .and_then(|x| x.as_array());
        let item = match entry_items.and_then(|a| a.first()) {
            Some(i) => i,
            None => continue,
        };
        let image = item
            .pointer("/images/featured")
            .or_else(|| item.pointer("/images/icon"))
            .or_else(|| item.pointer("/images/smallIcon"))
            .or_else(|| e.pointer("/newDisplayAsset/renderImages/0/image"))
            .cloned()
            .unwrap_or(json!(""));
        if image.as_str().unwrap_or("").is_empty() {
            continue;
        }
        let name = item
            .get("name")
            .and_then(|x| x.as_str())
            .or_else(|| {
                e.get("bundle")
                    .and_then(|b| b.get("name"))
                    .and_then(|x| x.as_str())
            })
            .unwrap_or("Shop item");
        items.push(json!({
            "name": name,
            "image": image,
            "rarity": item.pointer("/rarity/value").cloned().or_else(|| e.pointer("/bundle/info/rarity/value").cloned()).unwrap_or(json!("Common")),
            "type": item.pointer("/type/displayValue").cloned().unwrap_or(json!("")),
            "price": price,
            "regularPrice": regular,
            "bundle": entry_items.map(|a| a.len() > 1).unwrap_or(false) || e.get("bundle").map(|b| !b.is_null()).unwrap_or(false)
        }));
    }
    Ok(json!({
        "date": v.pointer("/data/date").cloned().unwrap_or(Value::Null),
        "items": items,
        "source": "fortnite-api.com"
    }))
}

#[tauri::command]
pub async fn fortnite_shop() -> Result<Value, String> {
    blocking(fortnite_shop_blocking).await
}

/* ═══════════════════ RAINBOW SIX SIEGE (Arenyze public API) ═══════════════════ */

fn r6_profile_blocking(name: &str, platform: &str, key: &str) -> Result<Value, String> {
    let name = name.trim();
    if name.is_empty() {
        return Err("Enter your Ubisoft name.".into());
    }
    if key.trim().is_empty() {
        return Err("Add an R6 API key in Connections first (free at r6.arenyze.com).".into());
    }
    let plat = match platform.trim().to_lowercase().as_str() {
        "psn" => "psn",
        "xbl" => "xbl",
        _ => "uplay",
    };
    let headers = [("api-key", key.trim().to_string())];
    let url = format!(
        "{R6_API}/v2/profile?nameOnPlatform={}&platformType={}",
        enc(name),
        plat
    );
    let v = fetch_json(&url, &headers, 25).map_err(|(s, body)| match s {
        401 | 403 => "R6 API key is missing or invalid. Check it in Connections.".to_string(),
        404 => "Ubisoft player not found. Check the exact name and platform.".to_string(),
        0 => "Could not reach the R6 stats API (Arenyze). Check your connection.".to_string(),
        _ => format!(
            "R6 API returned HTTP {s}: {}",
            body.chars().take(120).collect::<String>()
        ),
    })?;

    let player = v.get("player").cloned().unwrap_or(Value::Null);
    let account = v.get("account").cloned().unwrap_or(Value::Null);
    let mut ranks: Vec<Value> = vec![];
    if let Some(boards) = v
        .pointer("/stats/platform_families_full_profiles/0/board_ids_full_profiles")
        .and_then(|x| x.as_array())
    {
        for b in boards {
            let board_id = b.get("board_id").and_then(|x| x.as_str()).unwrap_or("");
            if board_id != "ranked" && board_id != "ranked_solo" {
                continue;
            }
            if let Some(p) = b.pointer("/full_profiles/0/profile") {
                let wins = p.get("wins").and_then(|x| x.as_u64()).unwrap_or(0);
                let losses = p.get("losses").and_then(|x| x.as_u64()).unwrap_or(0);
                let kills = p.get("kills").and_then(|x| x.as_u64()).unwrap_or(0);
                let deaths = p.get("deaths").and_then(|x| x.as_u64()).unwrap_or(0);
                ranks.push(json!({
                    "board": board_id,
                    "name": if board_id == "ranked" { "Ranked Flex" } else { "Ranked Solo/Duo" },
                    "playlist": b.get("playlist").cloned().unwrap_or(Value::Null),
                    "seasonId": b.pointer("/full_profiles/0/season_id").cloned().unwrap_or(Value::Null),
                    "rank": p.get("rank").cloned().unwrap_or(json!(0)),
                    "rp": p.get("rank_points").cloned().unwrap_or(json!(0)),
                    "maxRank": p.get("max_rank").cloned().unwrap_or(json!(0)),
                    "maxRp": p.get("max_rank_points").cloned().unwrap_or(json!(0)),
                    "wins": wins,
                    "losses": losses,
                    "kills": kills,
                    "deaths": deaths,
                    "winRate": if wins + losses > 0 { (wins as f64 / (wins + losses) as f64 * 100.0).round() } else { 0.0 },
                    "kd": if deaths > 0 { (kills as f64 / deaths as f64 * 100.0).round() / 100.0 } else { kills as f64 },
                    "lastUpdated": p.get("update_time").cloned().unwrap_or(Value::Null),
                    "details": b.pointer("/full_profiles/0/season_statistics/details").cloned().unwrap_or(Value::Null)
                }));
            }
        }
    }

    // Operators (optional; ranked only)
    let mut operators: Vec<Value> = vec![];
    if let Ok(ops) = fetch_json(
        &format!(
            "{R6_API}/v2/operators?nameOnPlatform={}&platformType={}&modes=ranked",
            enc(name),
            plat
        ),
        &headers,
        25,
    ) {
        if let Some(list) = ops.pointer("/operators/operators").and_then(|x| x.as_array()) {
            let mut list2: Vec<Value> = list
                .iter()
                .map(|o| {
                    let kills = o.get("kills").and_then(|x| x.as_f64()).unwrap_or(0.0);
                    let deaths = o.get("deaths").and_then(|x| x.as_f64()).unwrap_or(0.0);
                    json!({
                        "operator": o.get("operator").cloned().unwrap_or(json!("")),
                        "side": o.get("side").cloned().unwrap_or(json!("")),
                        "kills": kills,
                        "deaths": deaths,
                        "roundsPlayed": o.get("roundsPlayed").cloned().unwrap_or(json!(0)),
                        "kd": if deaths > 0.0 { (kills / deaths * 100.0).round() / 100.0 } else { kills }
                    })
                })
                .collect();
            list2.sort_by(|a, b| {
                b["roundsPlayed"]
                    .as_f64()
                    .unwrap_or(0.0)
                    .partial_cmp(&a["roundsPlayed"].as_f64().unwrap_or(0.0))
                    .unwrap_or(std::cmp::Ordering::Equal)
            });
            list2.truncate(12);
            operators = list2;
        }
    }

    Ok(json!({
        "player": {
            "name": player.get("nameOnPlatform").cloned().unwrap_or(json!(name)),
            "platform": player.get("platformType").cloned().unwrap_or(json!(plat))
        },
        "account": {
            "level": account.get("level").cloned().unwrap_or(json!(0)),
            "avatar": account.get("profilePicture").cloned().unwrap_or(json!(""))
        },
        "ranks": ranks,
        "operators": operators,
        "banned": v.get("banned").cloned().unwrap_or(Value::Null),
        "source": "Arenyze R6 public API"
    }))
}

#[tauri::command]
pub async fn r6_profile(name: String, platform: String, key: String) -> Result<Value, String> {
    blocking(move || r6_profile_blocking(&name, &platform, &key)).await
}

/* ═══════════════════ COUNTER-STRIKE 2 (Steam Web API) ═══════════════════ */

fn steam_resolve(input: &str, key: &str) -> Result<String, String> {
    let raw = input.trim().trim_end_matches('/');
    let token = if let Some(rest) = raw.split("/profiles/").nth(1) {
        rest.split(['/', '?']).next().unwrap_or("").to_string()
    } else if let Some(rest) = raw.split("/id/").nth(1) {
        rest.split(['/', '?']).next().unwrap_or("").to_string()
    } else {
        raw.to_string()
    };
    if token.chars().all(|c| c.is_ascii_digit()) && token.len() == 17 {
        return Ok(token);
    }
    let url = format!(
        "https://api.steampowered.com/ISteamUser/ResolveVanityURL/v1/?key={}&vanityurl={}",
        enc(key),
        enc(&token)
    );
    let v = fetch_json(&url, &[], 15)
        .map_err(|_| "Could not reach Steam. Check your connection.".to_string())?;
    match v.pointer("/response/success").and_then(|x| x.as_u64()) {
        Some(1) => v
            .pointer("/response/steamid")
            .and_then(|x| x.as_str())
            .map(|x| x.to_string())
            .ok_or_else(|| "Steam profile not found.".to_string()),
        _ => Err("Steam profile not found. Use a SteamID64, profile URL or vanity name.".into()),
    }
}

fn cs2_profile_blocking(steam: &str, key: &str) -> Result<Value, String> {
    let key = key.trim();
    if key.is_empty() {
        return Err(
            "Add a Steam Web API key in Connections first (free at steamcommunity.com/dev/apikey)."
                .into(),
        );
    }
    if steam.trim().is_empty() {
        return Err("Enter a Steam ID, profile URL or vanity name.".into());
    }
    let steam_id = steam_resolve(steam, key)?;
    let sum = fetch_json(
        &format!(
            "https://api.steampowered.com/ISteamUser/GetPlayerSummaries/v2/?key={}&steamids={}",
            enc(key),
            &steam_id
        ),
        &[],
        15,
    )
    .map_err(|(s, _)| {
        if s == 403 || s == 401 {
            "Steam API key is invalid. Check it in Connections.".to_string()
        } else {
            "Could not reach Steam. Check your connection.".to_string()
        }
    })?;
    let p = sum.pointer("/response/players/0").cloned().unwrap_or(Value::Null);
    if p.is_null() {
        return Err("Steam profile not found.".into());
    }

    let stats_res = fetch_json(
        &format!(
            "https://api.steampowered.com/ISteamUserStats/GetUserStatsForGame/v2/?appid=730&key={}&steamid={}",
            enc(key),
            &steam_id
        ),
        &[],
        15,
    );
    let mut map = serde_json::Map::new();
    if let Ok(sv) = &stats_res {
        if let Some(arr) = sv.pointer("/playerstats/stats").and_then(|x| x.as_array()) {
            for st in arr {
                if let (Some(k), Some(v)) = (
                    st.get("name").and_then(|x| x.as_str()),
                    st.get("value").and_then(|x| x.as_f64()),
                ) {
                    map.insert(k.to_string(), json!(v));
                }
            }
        }
    }
    let g = |k: &str| map.get(k).and_then(|v| v.as_f64()).unwrap_or(0.0);
    let kills = g("total_kills");
    let deaths = g("total_deaths");
    let hs = g("total_kills_headshot");
    let shots = g("total_shots_fired");
    let hits = g("total_shots_hit");
    let kd = if deaths > 0.0 { (kills / deaths * 100.0).round() / 100.0 } else { kills };
    let hs_pct = if kills > 0.0 { (hs / kills * 1000.0).round() / 10.0 } else { 0.0 };
    let acc = if shots > 0.0 { (hits / shots * 1000.0).round() / 10.0 } else { 0.0 };
    Ok(json!({
        "player": {
            "steamId": steam_id,
            "name": p.get("personaname").cloned().unwrap_or(json!("")),
            "avatar": p.get("avatarfull").cloned().unwrap_or(json!("")),
            "profileUrl": p.get("profileurl").cloned().unwrap_or(json!("")),
            "countryCode": p.get("loccountrycode").cloned().unwrap_or(Value::Null),
            "created": p.get("timecreated").cloned().unwrap_or(Value::Null)
        },
        "stats": {
            "kills": kills, "deaths": deaths, "kd": kd,
            "headshots": hs, "hsPct": hs_pct,
            "shotsFired": shots, "shotsHit": hits, "accuracy": acc,
            "matchesPlayed": g("total_matches_played"), "matchesWon": g("total_matches_won"),
            "roundsPlayed": g("total_rounds_played"), "roundsWon": g("total_wins"),
            "mvps": g("total_mvps"), "damage": g("total_damage_done"),
            "timePlayed": g("total_time_played"),
            "knifeKills": g("total_kills_knife"), "awpKills": g("total_kills_awp"),
            "ak47Kills": g("total_kills_ak47"), "m4a1Kills": g("total_kills_m4a1")
        },
        "hasStats": !map.is_empty(),
        "source": "Steam Web API"
    }))
}

#[tauri::command]
pub async fn cs2_profile(steam: String, key: String) -> Result<Value, String> {
    blocking(move || cs2_profile_blocking(&steam, &key)).await
}

/* ═══════════════════ DOTA 2 (OpenDota) ═══════════════════ */

static DOTA_HERO_CACHE: OnceLock<Mutex<Option<(Instant, HashMap<String, Value>)>>> = OnceLock::new();

fn dota_heroes() -> HashMap<String, Value> {
    cached_map(&DOTA_HERO_CACHE, 12 * 3600, || {
        let mut map = HashMap::new();
        if let Ok(v) = fetch_json("https://api.opendota.com/api/constants/heroes", &[], 20) {
            if let Some(obj) = v.as_object() {
                for (id, h) in obj {
                    let npc = h.get("name").and_then(|x| x.as_str()).unwrap_or("");
                    let short = npc.trim_start_matches("npc_dota_hero_");
                    let img = h.get("img").and_then(|x| x.as_str()).unwrap_or("");
                    let img = if img.is_empty() {
                        String::new()
                    } else {
                        format!(
                            "https://cdn.cloudflare.steamstatic.com{}",
                            img.trim_end_matches('?')
                        )
                    };
                    map.insert(
                        id.clone(),
                        json!({
                            "name": h.get("localized_name").cloned().unwrap_or(json!(short)),
                            "img": img
                        }),
                    );
                }
            }
        }
        map
    })
}

fn dota_rank_name(tier: u64) -> Option<String> {
    if tier == 0 {
        return None;
    }
    let medal = match tier / 10 {
        1 => "Herald",
        2 => "Guardian",
        3 => "Crusader",
        4 => "Archon",
        5 => "Legend",
        6 => "Ancient",
        7 => "Divine",
        8 => "Immortal",
        _ => return None,
    };
    let star = tier % 10;
    if star > 0 && medal != "Immortal" {
        Some(format!("{medal} {star}"))
    } else {
        Some(medal.to_string())
    }
}

fn dota_mode_name(mode: u64) -> &'static str {
    match mode {
        1 => "All Pick",
        2 => "Captains Mode",
        3 => "Random Draft",
        4 => "Single Draft",
        5 => "All Random",
        16 => "Captains Draft",
        22 => "Ranked All Pick",
        23 => "Turbo",
        _ => "Match",
    }
}

fn dota_profile_blocking(input: &str) -> Result<Value, String> {
    let q = input.trim();
    if q.is_empty() {
        return Err("Enter a Steam account ID, SteamID64 or Dota name.".into());
    }
    let digits = q.chars().all(|c| c.is_ascii_digit());
    let account_id: u64 = if digits && q.len() <= 10 {
        q.parse().unwrap_or(0)
    } else if digits && q.len() == 17 {
        q.parse::<u64>().unwrap_or(0).saturating_sub(76561197960265728)
    } else {
        let s = fetch_json(
            &format!("https://api.opendota.com/api/search?q={}", enc(q)),
            &[],
            15,
        )
        .map_err(|_| "Could not reach OpenDota. Check your connection.".to_string())?;
        let arr = s.as_array().cloned().unwrap_or_default();
        if arr.is_empty() {
            return Err("No Dota player found with that name.".into());
        }
        let lower = q.to_lowercase();
        let pick = arr
            .iter()
            .find(|p| {
                p.get("personaname")
                    .and_then(|n| n.as_str())
                    .map(|n| n.to_lowercase() == lower)
                    .unwrap_or(false)
            })
            .or_else(|| arr.first())
            .and_then(|p| p.get("account_id").and_then(|a| a.as_u64()))
            .unwrap_or(0);
        pick
    };
    if account_id == 0 {
        return Err("That Dota account ID looks invalid.".into());
    }

    let player = fetch_json(
        &format!("https://api.opendota.com/api/players/{account_id}"),
        &[],
        20,
    )
    .map_err(|(s, _)| match s {
        404 => "Dota player not found on OpenDota.".to_string(),
        0 => "Could not reach OpenDota. Check your connection.".to_string(),
        _ => format!("OpenDota returned HTTP {s}."),
    })?;
    let profile = player.get("profile").cloned().unwrap_or(Value::Null);
    if profile.is_null() {
        return Err("This Steam account has no public Dota profile.".into());
    }
    let recent = fetch_json(
        &format!("https://api.opendota.com/api/players/{account_id}/recentMatches"),
        &[],
        20,
    )
    .unwrap_or(json!([]));
    let heroes = dota_heroes();

    let mut matches: Vec<Value> = vec![];
    let (mut wins, mut total) = (0u32, 0u32);
    let (mut k, mut d, mut a, mut gpm, mut dur) = (0.0f64, 0.0f64, 0.0f64, 0.0f64, 0.0f64);
    if let Some(arr) = recent.as_array() {
        for m in arr {
            let hero_id = m.get("hero_id").and_then(|x| x.as_u64()).unwrap_or(0);
            let hero = heroes.get(&hero_id.to_string());
            let kills = m.get("kills").and_then(|x| x.as_f64()).unwrap_or(0.0);
            let deaths = m.get("deaths").and_then(|x| x.as_f64()).unwrap_or(0.0);
            let assists = m.get("assists").and_then(|x| x.as_f64()).unwrap_or(0.0);
            let slot = m.get("player_slot").and_then(|x| x.as_u64()).unwrap_or(0);
            let radiant_win = m.get("radiant_win").and_then(|x| x.as_bool()).unwrap_or(false);
            let won = radiant_win == (slot < 128);
            let duration = m.get("duration").and_then(|x| x.as_u64()).unwrap_or(0);
            let gpm_v = m.get("gold_per_min").and_then(|x| x.as_f64()).unwrap_or(0.0);
            total += 1;
            if won {
                wins += 1;
            }
            k += kills;
            d += deaths;
            a += assists;
            gpm += gpm_v;
            dur += duration as f64;
            matches.push(json!({
                "matchId": m.get("match_id").cloned().unwrap_or(Value::Null),
                "hero": hero.and_then(|h| h.get("name")).cloned().unwrap_or(json!("Hero")),
                "heroImg": hero.and_then(|h| h.get("img")).cloned().unwrap_or(json!("")),
                "win": won,
                "kills": kills, "deaths": deaths, "assists": assists,
                "kda": ((kills + assists) / deaths.max(1.0) * 100.0).round() / 100.0,
                "gpm": gpm_v,
                "xpm": m.get("xp_per_min").cloned().unwrap_or(json!(0)),
                "lastHits": m.get("last_hits").cloned().unwrap_or(json!(0)),
                "heroDamage": m.get("hero_damage").cloned().unwrap_or(json!(0)),
                "duration": duration,
                "mode": dota_mode_name(m.get("game_mode").and_then(|x| x.as_u64()).unwrap_or(0)),
                "started": m.get("start_time").cloned().unwrap_or(json!(0))
            }));
        }
    }
    let n = total.max(1) as f64;
    let rank_tier = player
        .get("rank_tier")
        .and_then(|x| x.as_u64())
        .or_else(|| profile.get("rank_tier").and_then(|x| x.as_u64()))
        .unwrap_or(0);
    Ok(json!({
        "player": {
            "accountId": account_id,
            "name": profile.get("personaname").cloned().unwrap_or(json!("")),
            "avatar": profile.get("avatarfull").cloned().unwrap_or(json!("")),
            "profileUrl": profile.get("profileurl").cloned().unwrap_or(json!("")),
            "countryCode": profile.get("loccountrycode").cloned().unwrap_or(Value::Null),
            "rank": dota_rank_name(rank_tier).unwrap_or_else(|| "Not calibrated".to_string()),
            "rankTier": rank_tier
        },
        "summary": {
            "games": total, "wins": wins, "losses": total.saturating_sub(wins),
            "winRate": if total > 0 { (wins as f64 / total as f64 * 100.0).round() } else { 0.0 },
            "avgKills": (k / n * 10.0).round() / 10.0,
            "avgDeaths": (d / n * 10.0).round() / 10.0,
            "avgAssists": (a / n * 10.0).round() / 10.0,
            "kda": ((k + a) / d.max(1.0) * 100.0).round() / 100.0,
            "avgGpm": (gpm / n).round(),
            "avgDuration": (dur / n).round()
        },
        "matches": matches,
        "source": "OpenDota"
    }))
}

#[tauri::command]
pub async fn dota_profile(account: String) -> Result<Value, String> {
    blocking(move || dota_profile_blocking(&account)).await
}

/* ═══════════════════ LEAGUE OF LEGENDS (local League client) ═══════════════════ */

fn find_league_lockfile(extra: Option<&str>) -> Option<std::path::PathBuf> {
    let mut candidates: Vec<std::path::PathBuf> = vec![];
    if let Some(extra) = extra {
        let p = std::path::PathBuf::from(extra.trim());
        if p.is_file() {
            candidates.push(p);
        } else if !extra.trim().is_empty() {
            candidates.push(p.join("lockfile"));
            candidates.push(p.join("League of Legends").join("lockfile"));
        }
    }
    for drive in ["C", "D", "E", "F", "G"] {
        candidates.push(std::path::PathBuf::from(format!(
            r"{drive}:\Riot Games\League of Legends\lockfile"
        )));
    }
    if let Some(local) = dirs::data_local_dir() {
        candidates.push(local.join("Riot Games").join("League of Legends").join("lockfile"));
    }
    candidates.into_iter().find(|p| p.exists())
}

fn lcu_get(base: &str, auth: &str, path: &str) -> Result<Value, String> {
    fetch_json(&format!("{base}{path}"), &[("Authorization", auth.to_string())], 6)
        .map_err(|(s, _)| format!("LCU {path} -> HTTP {s}"))
}

fn ddragon_champions(version: &str) -> HashMap<String, Value> {
    let mut map = HashMap::new();
    if let Ok(v) = fetch_json(
        &format!("https://ddragon.leagueoflegends.com/cdn/{version}/data/en_US/champion.json"),
        &[],
        15,
    ) {
        if let Some(data) = v.get("data").and_then(|d| d.as_object()) {
            for (name, c) in data {
                let key = c.get("key").and_then(|k| k.as_str()).unwrap_or("").to_string();
                if key.is_empty() {
                    continue;
                }
                map.insert(
                    key,
                    json!({
                        "name": name,
                        "icon": format!("https://ddragon.leagueoflegends.com/cdn/{version}/img/champion/{name}.png")
                    }),
                );
            }
        }
    }
    map
}

fn lol_profile_blocking(extra_path: Option<&str>) -> Result<Value, String> {
    let lf = find_league_lockfile(extra_path).ok_or_else(|| {
        "League of Legends client is not running (no lockfile found). Start League and sign in, then connect."
            .to_string()
    })?;
    let content = std::fs::read_to_string(&lf).map_err(|e| e.to_string())?;
    let parts: Vec<&str> = content.trim().split(':').collect();
    if parts.len() < 5 {
        return Err("League lockfile could not be read.".into());
    }
    let port = parts[2];
    let password = parts[3..parts.len() - 1].join(":");
    let protocol = parts[parts.len() - 1];
    let base = format!("{protocol}://127.0.0.1:{port}");
    let auth = format!(
        "Basic {}",
        base64::Engine::encode(
            &base64::engine::general_purpose::STANDARD,
            format!("riot:{password}")
        )
    );

    let summoner = lcu_get(&base, &auth, "/lol-summoner/v1/current-summoner")
        .map_err(|_| "League client is open but not signed in yet.".to_string())?;
    let display_name = summoner
        .get("gameName")
        .and_then(|x| x.as_str())
        .filter(|s| !s.is_empty())
        .map(|s| {
            let tag = summoner.get("tagLine").and_then(|x| x.as_str()).unwrap_or("");
            if tag.is_empty() { s.to_string() } else { format!("{s}#{tag}") }
        })
        .or_else(|| summoner.get("displayName").and_then(|x| x.as_str()).map(|s| s.to_string()))
        .unwrap_or_else(|| "Summoner".to_string());
    let level = summoner.get("summonerLevel").and_then(|x| x.as_u64()).unwrap_or(0);
    let icon_id = summoner.get("profileIconId").and_then(|x| x.as_u64()).unwrap_or(0);
    let puuid = summoner.get("puuid").and_then(|x| x.as_str()).unwrap_or("").to_string();
    let summoner_id = summoner.get("summonerId").and_then(|x| x.as_str()).unwrap_or("").to_string();

    let mut version = "14.1.1".to_string();
    if let Ok(v) = fetch_json("https://ddragon.leagueoflegends.com/api/versions.json", &[], 12) {
        if let Some(first) = v.as_array().and_then(|a| a.first()).and_then(|x| x.as_str()) {
            version = first.to_string();
        }
    }

    // Ranked stats
    let mut ranks: Vec<Value> = vec![];
    if let Ok(rs) = lcu_get(&base, &auth, "/lol-ranked/v1/current-ranked-stats") {
        if let Some(qm) = rs.get("queueMap").and_then(|q| q.as_object()) {
            for (queue, r) in qm {
                if queue == "RANKED_SOLO_5x5" || queue == "RANKED_FLEX_SR" {
                    if r.get("tier").and_then(|t| t.as_str()).unwrap_or("NONE") == "NONE" {
                        continue;
                    }
                    ranks.push(json!({
                        "queue": if queue == "RANKED_SOLO_5x5" { "Solo/Duo" } else { "Flex" },
                        "tier": r.get("tier").cloned().unwrap_or(json!("")),
                        "division": r.get("division").cloned().unwrap_or(json!("")),
                        "lp": r.get("leaguePoints").cloned().unwrap_or(json!(0)),
                        "wins": r.get("wins").cloned().unwrap_or(json!(0)),
                        "losses": r.get("losses").cloned().unwrap_or(json!(0))
                    }));
                }
            }
        }
    }

    // Recent matches
    let champions = ddragon_champions(&version);
    let mut matches: Vec<Value> = vec![];
    let mh = lcu_get(
        &base,
        &auth,
        "/lol-match-history/v1/products/lol/current-summoner/matches?begIndex=0&endIndex=10",
    )
    .or_else(|_| {
        lcu_get(
            &base,
            &auth,
            &format!("/lol-match-history/v1/products/lol/{puuid}/matches?begIndex=0&endIndex=10"),
        )
    });
    if let Ok(mhv) = mh {
        let games_val = mhv.pointer("/games/games").cloned().unwrap_or_else(|| mhv.get("games").cloned().unwrap_or(json!([])));
        // LCU returns games.games for modern clients; older shape may be games: [...]
        let games = if games_val.is_array() {
            games_val.as_array().cloned().unwrap_or_default()
        } else {
            mhv.pointer("/games/games").and_then(|g| g.as_array()).cloned().unwrap_or_default()
        };
        for g in games.iter().take(10) {
            let duration = g.get("gameDuration").and_then(|x| x.as_u64()).unwrap_or(0);
            let creation = g.get("gameCreation").and_then(|x| x.as_u64()).unwrap_or(0);
            let mode = g.get("gameMode").and_then(|x| x.as_str()).unwrap_or("").to_string();
            let queue_id = g.get("queueId").and_then(|x| x.as_u64()).unwrap_or(0);
            // Which participant am I?
            let mut my_id: Option<u64> = None;
            if let Some(ids) = g.get("participantIdentities").and_then(|x| x.as_array()) {
                for pi in ids {
                    let player = pi.get("player").cloned().unwrap_or(Value::Null);
                    let sid = player.get("summonerId").and_then(|x| x.as_str()).unwrap_or("");
                    let pp = player.get("puuid").and_then(|x| x.as_str()).unwrap_or("");
                    let match_id = (!summoner_id.is_empty() && sid == summoner_id)
                        || (!puuid.is_empty() && pp == puuid);
                    if match_id {
                        my_id = pi.get("participantId").and_then(|x| x.as_u64());
                    }
                }
            }
            let participants = g.get("participants").and_then(|x| x.as_array()).cloned().unwrap_or_default();
            let me = participants
                .iter()
                .find(|p| my_id.is_some() && p.get("participantId").and_then(|x| x.as_u64()) == my_id)
                .or_else(|| participants.first());
            let (champ_id, kills, deaths, assists, win) = match me {
                Some(p) => {
                    let st = p.get("stats").cloned().unwrap_or(Value::Null);
                    (
                        p.get("championId").and_then(|x| x.as_u64()).unwrap_or(0),
                        st.get("kills").and_then(|x| x.as_u64()).unwrap_or(0),
                        st.get("deaths").and_then(|x| x.as_u64()).unwrap_or(0),
                        st.get("assists").and_then(|x| x.as_u64()).unwrap_or(0),
                        st.get("win").and_then(|x| x.as_bool()).unwrap_or(false),
                    )
                }
                None => (0, 0, 0, 0, false),
            };
            let champ = champions.get(&champ_id.to_string());
            matches.push(json!({
                "champion": champ.and_then(|c| c.get("name")).cloned().unwrap_or(json!("Unknown")),
                "championIcon": champ.and_then(|c| c.get("icon")).cloned().unwrap_or(json!("")),
                "win": win,
                "kills": kills, "deaths": deaths, "assists": assists,
                "kda": (((kills + assists) as f64) / (deaths.max(1) as f64) * 100.0).round() / 100.0,
                "mode": mode,
                "queueId": queue_id,
                "duration": duration,
                "creation": creation
            }));
        }
    }

    Ok(json!({
        "player": {
            "name": display_name,
            "level": level,
            "icon": if icon_id > 0 { format!("https://ddragon.leagueoflegends.com/cdn/{version}/img/profileicon/{icon_id}.png") } else { String::new() },
            "puuid": puuid,
            "patch": version
        },
        "ranks": ranks,
        "matches": matches,
        "source": "Local League of Legends client"
    }))
}

#[tauri::command]
pub async fn lol_profile(league_path: Option<String>) -> Result<Value, String> {
    blocking(move || lol_profile_blocking(league_path.as_deref())).await
}
