use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::fs;
use std::path::PathBuf;
use std::sync::Mutex;
use std::time::Instant;
use tauri::Manager;
use tauri::Emitter;
use tauri::tray::{TrayIconBuilder, TrayIconEvent, MouseButton, MouseButtonState};
use tauri::menu::{MenuBuilder, MenuItemBuilder};

mod stats;
mod discord;
mod games;

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct Lockfile {
    pub port: String,
    pub password: String,
    pub protocol: String,
}

fn local_app_data() -> PathBuf {
    dirs::data_local_dir().unwrap_or_default()
}

fn lockfile_path() -> PathBuf {
    local_app_data().join("Riot Games").join("Riot Client").join("Config").join("lockfile")
}

fn read_lockfile() -> Result<Lockfile, String> {
    let path = lockfile_path();
    if !path.exists() {
        return Err("Valorant is not running — no lockfile found.".into());
    }
    let content = fs::read_to_string(&path).map_err(|e| e.to_string())?;
    let parts: Vec<&str> = content.trim().split(':').collect();
    if parts.len() < 5 {
        return Err("Lockfile could not be read.".into());
    }
    let port = parts[2].to_string();
    let password = parts[3..parts.len() - 1].join(":");
    let protocol = parts[parts.len() - 1].to_string();
    Ok(Lockfile { port, password, protocol })
}

fn data_dir(app: &tauri::AppHandle) -> PathBuf {
    app.path().app_data_dir().unwrap_or_default()
}

fn data_file(app: &tauri::AppHandle) -> PathBuf {
    data_dir(app).join("tracker-data.json")
}

fn base_url(lock: &Lockfile) -> String {
    format!("{}://127.0.0.1:{}", lock.protocol, lock.port)
}

fn auth_headers(token: &str, entitlement: &str, client_version: &str) -> Vec<(&'static str, String)> {
    vec![
        ("Authorization", format!("Bearer {}", token)),
        ("X-Riot-Entitlements-JWT", entitlement.to_string()),
        ("X-Riot-ClientPlatform", "ew0KCSJwbGF0Zm9ybVR5cGUiOiAiUEMiLA0KCSJwbGF0Zm9ybU9TIjogIldpbmRvd3MiLA0KCSJwbGF0Zm9ybU9TVmVyc2lvbiI6ICIxMC4wLjE5MDQyLjEuMjU2LjY0Yml0IiwNCgkicGxhdGZvcm1DaGlwc2V0IjogIlVua25vd24iDQp9".to_string()),
        ("X-Riot-ClientVersion", client_version.to_string()),
    ]
}

fn http_get(url: &str, headers: &[(&str, String)]) -> Result<serde_json::Value, String> {
    let client = reqwest::blocking::Client::builder()
        .danger_accept_invalid_certs(true)
        .timeout(std::time::Duration::from_secs(6))
        .build()
        .map_err(|e| e.to_string())?;
    let mut req = client.get(url);
    for (k, v) in headers {
        req = req.header(*k, v);
    }
    let resp = req.send().map_err(|e| e.to_string())?;
    if !resp.status().is_success() {
        return Err(format!("HTTP {}", resp.status()));
    }
    resp.json::<serde_json::Value>().map_err(|e| e.to_string())
}

fn http_put(url: &str, body: &serde_json::Value, headers: &[(&str, String)]) -> Result<serde_json::Value, String> {
    let client = reqwest::blocking::Client::builder()
        .danger_accept_invalid_certs(true)
        .timeout(std::time::Duration::from_secs(6))
        .build()
        .map_err(|e| e.to_string())?;
    let mut req = client.put(url).json(body);
    for (k, v) in headers {
        req = req.header(*k, v);
    }
    let resp = req.send().map_err(|e| e.to_string())?;
    if !resp.status().is_success() {
        return Err(format!("HTTP {}", resp.status()));
    }
    resp.json::<serde_json::Value>().map_err(|e| e.to_string())
}

fn http_post(url: &str, body: &serde_json::Value, headers: &[(&str, String)]) -> Result<serde_json::Value, String> {
    let client = reqwest::blocking::Client::builder()
        .danger_accept_invalid_certs(true)
        .timeout(std::time::Duration::from_secs(8))
        .build()
        .map_err(|e| e.to_string())?;
    let mut req = client.post(url).json(body);
    for (k, v) in headers {
        req = req.header(*k, v);
    }
    let resp = req.send().map_err(|e| e.to_string())?;
    if !resp.status().is_success() {
        return Err(format!("HTTP {}", resp.status()));
    }
    resp.json::<serde_json::Value>().map_err(|e| e.to_string())
}

fn http_get_retry(url: &str, headers: &[(&str, String)], attempts: u32) -> Result<serde_json::Value, String> {
    let mut last = String::from("unknown error");
    for i in 0..attempts.max(1) {
        match http_get(url, headers) {
            Ok(v) => return Ok(v),
            Err(e) => {
                last = e;
                if i + 1 < attempts {
                    std::thread::sleep(std::time::Duration::from_millis(350));
                }
            }
        }
    }
    Err(last)
}

fn fetch_entitlements(base: &str, password: &str) -> Result<serde_json::Value, String> {
    let client = reqwest::blocking::Client::builder()
        .danger_accept_invalid_certs(true)
        .timeout(std::time::Duration::from_secs(4))
        .build()
        .map_err(|e| e.to_string())?;
    let basic = format!(
        "Basic {}",
        base64::Engine::encode(
            &base64::engine::general_purpose::STANDARD,
            format!("riot:{}", password)
        )
    );
    let mut last = "The Riot client did not return a session.".to_string();
    for _ in 0..6 {
        match client
            .get(format!("{}/entitlements/v1/token", base))
            .header("Authorization", basic.clone())
            .send()
        {
            Ok(resp) => {
                let status = resp.status();
                let body = resp.text().unwrap_or_default();
                if status.is_success() {
                    if let Ok(v) = serde_json::from_str::<serde_json::Value>(&body) {
                        return Ok(v);
                    }
                }
                last = if body.to_lowercase().contains("not ready") {
                    "The Riot client is still starting or signed out.".to_string()
                } else if status.as_u16() == 401 || status.as_u16() == 403 {
                    "The Riot client session expired. Sign in again.".to_string()
                } else {
                    format!("The Riot client answered HTTP {}.", status)
                };
            }
            Err(_e) => {
                last = "The Riot client is not running or is still starting.".to_string();
            }
        }
        std::thread::sleep(std::time::Duration::from_millis(400));
    }
    Err(last)
}

fn ensure_session() -> Result<(Lockfile, String, String, String, String, String, String), String> {
    let lock = read_lockfile()?;
    let base = base_url(&lock);
    let token = fetch_entitlements(&base, &lock.password)?;
    let access_token = token.get("accessToken").and_then(|v| v.as_str()).unwrap_or("").to_string();
    let entitlement = token.get("token").and_then(|v| v.as_str()).unwrap_or("").to_string();
    let puuid = token.get("subject").and_then(|v| v.as_str()).unwrap_or("").to_string();

    let mut client_version = String::new();
    let log_path = local_app_data().join("VALORANT").join("Saved").join("Logs").join("ShooterGame.log");
    if let Ok(content) = fs::read_to_string(&log_path) {
        for line in content.lines() {
            if line.contains("CI server version:") {
                if let Some(pos) = line.find("CI server version:") {
                    let v = line[pos + "CI server version:".len()..].trim();
                    let v = v.split_whitespace().next().unwrap_or("");
                    client_version = v.to_string();
                }
            }
        }
    }
    if client_version.is_empty() {
        client_version = "release-13.11-shipping-8-6022148".to_string();
    }

    let mut region = "na".to_string();
    let mut shard = "na".to_string();
    if let Ok(content) = fs::read_to_string(&log_path) {
        if let Some(idx) = content.find("https://glz-") {
            let rest = &content[idx..];
            if let Some(start) = rest.find("glz-") {
                let s = &rest[start + 4..];
                if let Some(end) = s.find(".a.pvp.net") {
                    let host = &s[..end];
                    let parts: Vec<&str> = host.split('.').collect();
                    if parts.len() >= 2 {
                        let left = parts[0];
                        let r = left.split('-').next().unwrap_or("na");
                        region = r.to_string();
                        shard = parts[1].to_string();
                    }
                }
            }
        }
    }

    Ok((lock, access_token, entitlement, puuid, region, shard, client_version))
}

fn rank_name(tier: u32) -> String {
    match tier {
        0 => "Unranked".to_string(),
        1..=2 => "Unranked".to_string(),
        3..=5 => format!("Iron {}", tier - 2),
        6..=8 => format!("Bronze {}", tier - 5),
        9..=11 => format!("Silver {}", tier - 8),
        12..=14 => format!("Gold {}", tier - 11),
        15..=17 => format!("Platinum {}", tier - 14),
        18..=20 => format!("Diamond {}", tier - 17),
        21..=23 => format!("Ascendant {}", tier - 20),
        24..=26 => format!("Immortal {}", tier - 23),
        27 => "Radiant".to_string(),
        _ => "Unranked".to_string(),
    }
}

fn map_name(code: &str) -> String {
    let code = code.split('/').filter(|s| !s.is_empty()).last().unwrap_or(code);
    let m: HashMap<&str, &str> = [
        ("Ascent","Ascent"),("Bonsai","Split"),("Canyon","Fracture"),("Duality","Bind"),
        ("Foxtrot","Breeze"),("Infinity","Abyss"),("Jam","Lotus"),("Juliett","Sunset"),
        ("Pitt","Pearl"),("Port","Icebox"),("Rook","Corrode"),("Triad","Haven"),
        ("AbilityDraft","Gauntlet"),("NPEV2","Basic Training"),("Plummet","Summit"),
        ("Range","The Range"),("RangeV2","The Range")
    ].iter().cloned().collect();
    m.get(code).map(|s| s.to_string()).unwrap_or_else(|| code.replace('_', " "))
}

fn fetch_agents() -> HashMap<String, (String, String)> {
    let mut map = HashMap::new();
    if let Ok(data) = http_get("https://valorant-api.com/v1/agents", &[]) {
        if let Some(arr) = data.get("data").and_then(|d| d.as_array()) {
            for a in arr {
                let uuid = a.get("uuid").and_then(|v| v.as_str()).unwrap_or("").to_string();
                let name = a.get("displayName").and_then(|v| v.as_str()).unwrap_or("").to_string();
                let icon = a.get("displayIcon").and_then(|v| v.as_str()).unwrap_or("").to_string();
                if !uuid.is_empty() && !name.is_empty() && !map.contains_key(&uuid) {
                    map.insert(uuid, (name, icon));
                }
            }
        }
    }
    map
}

fn fetch_lobby_stats(puuid: &str, base_pd: &str, headers: &[(&str, String)]) -> serde_json::Value {    let mmr_url = format!("{}/mmr/v1/players/{}", base_pd, puuid);
    let mmr_data = http_get(&mmr_url, headers).unwrap_or(serde_json::json!({}));
    let latest = mmr_data.get("LatestCompetitiveUpdate").cloned().unwrap_or(serde_json::json!({}));
    let tier = latest.get("TierAfterUpdate").and_then(|v| v.as_u64()).unwrap_or(0) as u32;
    let rr = latest.get("RankedRatingAfterUpdate").and_then(|v| v.as_u64()).unwrap_or(0) as u32;
    // winrate + recent form from competitiveupdates
    let mut wins = 0u32;
    let mut games = 0u32;
    let mut form: Vec<&str> = Vec::new();
    let upd_url = format!("{}/mmr/v1/players/{}/competitiveupdates?startIndex=0&endIndex=10&queue=competitive", base_pd, puuid);
    if let Ok(upd) = http_get(&upd_url, headers) {
        if let Some(ms) = upd.get("Matches").and_then(|v| v.as_array()) {
            games = ms.len() as u32;
            for m in ms {
                let earned = m.get("RankedRatingEarned").and_then(|v| v.as_i64()).unwrap_or(0);
                let mv = m.get("CompetitiveMovement").and_then(|v| v.as_str()).unwrap_or("");
                let win = earned > 0
                    || mv.eq_ignore_ascii_case("INCREASED")
                    || mv.eq_ignore_ascii_case("PROMOTED");
                if win { wins += 1; }
                if form.len() < 5 { form.push(if win { "W" } else { "L" }); }
            }
        }
    }
    form.reverse(); // oldest → newest
    let level_url = format!("{}/account-xp/v1/players/{}", base_pd, puuid);
    let level = http_get(&level_url, headers).ok()
        .and_then(|d| d.pointer("/Progress/Level").and_then(|v| v.as_u64()).map(|x| x as u32))
        .unwrap_or(0);
    let win_rate = if games > 0 { (wins as f64 / games as f64 * 100.0).round() as u32 } else { 0 };
    let smurf = level > 0 && level < 80 && tier >= 16;
    serde_json::json!({
        "tier": tier,
        "tierName": rank_name(tier),
        "rr": rr,
        "wins": wins,
        "games": games,
        "winRate": win_rate,
        "level": level,
        "smurf": smurf,
        "form": form
    })
}

// ---------- commands ----------

/// Lobby scouting is re-polled every few seconds; cache each player's MMR and
/// form for 90s so a live poll costs two requests instead of thirty.
fn lobby_cache() -> &'static Mutex<HashMap<String, (Instant, serde_json::Value)>> {
    static C: std::sync::OnceLock<Mutex<HashMap<String, (Instant, serde_json::Value)>>> =
        std::sync::OnceLock::new();
    C.get_or_init(|| Mutex::new(HashMap::new()))
}

fn fetch_lobby_stats_cached(puuid: &str, base_pd: &str, headers: &[(&str, String)]) -> serde_json::Value {
    if let Ok(g) = lobby_cache().lock() {
        if let Some((at, v)) = g.get(puuid) {
            if at.elapsed().as_secs() < 90 {
                return v.clone();
            }
        }
    }
    let v = fetch_lobby_stats(puuid, base_pd, headers);
    if let Ok(mut g) = lobby_cache().lock() {
        if g.len() > 200 {
            g.clear();
        }
        g.insert(puuid.to_string(), (Instant::now(), v.clone()));
    }
    v
}

/// Read the tracker JSON tolerantly: a UTF-8 BOM (written by some editors)
/// must never make the whole file look empty.
fn read_data_file(path: &PathBuf) -> serde_json::Value {
    let raw = fs::read_to_string(path).unwrap_or_default();
    let clean = raw.trim_start_matches('\u{feff}').trim_start();
    serde_json::from_str(clean).unwrap_or_else(|_| serde_json::json!({}))
}

/// Keep a copy of a file we are about to overwrite if it is not valid JSON,
/// so a bad write can never destroy the journal or the library silently.
fn backup_if_corrupt(path: &PathBuf) {
    let raw = fs::read_to_string(path).unwrap_or_default();
    let clean = raw.trim_start_matches('\u{feff}').trim_start();
    if clean.is_empty() {
        return;
    }
    if serde_json::from_str::<serde_json::Value>(clean).is_err() {
        let _ = fs::write(path.with_extension("json.bak"), raw);
    }
}

#[tauri::command]
fn get_settings(app: tauri::AppHandle) -> serde_json::Value {
    let path = data_file(&app);
    if path.exists() {
        let v = read_data_file(&path);
        if let Some(s) = v.get("settings") {
            return s.clone();
        }
    }
    serde_json::json!({
        "region": "na", "platform": "pc", "henrikKey": "",
        "overlayOpacity": 0.94, "overlayClickThrough": true,
        "overlayPosition": {"x":24,"y":150}, "refreshMs": 2000,
        "autoStartOverlay": false, "minimizeToTray": true,
        "overlayColumns": {"rank":true,"level":true,"winRate":true,"form":true}
    })
}

#[tauri::command]
fn save_settings(app: tauri::AppHandle, patch: serde_json::Value) -> serde_json::Value {
    let path = data_file(&app);
    let mut data: serde_json::Value = if path.exists() {
        read_data_file(&path)
    } else {
        serde_json::json!({"settings":{},"matches":[]})
    };
    if !data.is_object() {
        data = serde_json::json!({"settings":{},"matches":[]});
    }
    if !data.get("settings").map(|s| s.is_object()).unwrap_or(false) {
        data["settings"] = serde_json::json!({});
    }
    if let Some(settings) = data.get_mut("settings") {
        if let Some(obj) = patch.as_object() {
            for (k, v) in obj { settings[k] = v.clone(); }
        }
    }
    let out = data.get("settings").cloned().unwrap_or(serde_json::json!({}));
    backup_if_corrupt(&path);
    let _ = fs::create_dir_all(data_dir(&app));
    let _ = fs::write(&path, serde_json::to_string_pretty(&data).unwrap_or_default());
    out
}

#[tauri::command]
fn get_library(app: tauri::AppHandle) -> serde_json::Value {
    let path = data_file(&app);
    if path.exists() {
        let v = read_data_file(&path);
        if let Some(lib) = v.get("library") {
            return lib.clone();
        }
    }
    serde_json::json!({ "crosshairs": [], "lineups": [] })
}

#[tauri::command]
fn save_library(app: tauri::AppHandle, library: serde_json::Value) -> serde_json::Value {
    let path = data_file(&app);
    let mut data: serde_json::Value = if path.exists() {
        read_data_file(&path)
    } else {
        serde_json::json!({"settings": {}, "matches": [], "library": {"crosshairs": [], "lineups": []}})
    };
    if !data.is_object() {
        data = serde_json::json!({"settings": {}, "matches": [], "library": {"crosshairs": [], "lineups": []}});
    }
    data["library"] = library.clone();
    backup_if_corrupt(&path);
    let _ = fs::create_dir_all(data_dir(&app));
    let _ = fs::write(&path, serde_json::to_string_pretty(&data).unwrap_or_default());
    library
}

#[tauri::command]
fn get_matches(app: tauri::AppHandle) -> Vec<serde_json::Value> {
    let path = data_file(&app);
    if !path.exists() { return vec![]; }
    let data = read_data_file(&path);
    data.get("matches").and_then(|m| m.as_array()).cloned().unwrap_or_default()
}

#[tauri::command]
fn add_match(app: tauri::AppHandle, entry: serde_json::Value) -> bool {
    let path = data_file(&app);
    let mut data: serde_json::Value = if path.exists() {
        read_data_file(&path)
    } else {
        serde_json::json!({"settings":{},"matches":[]})
    };
    if !data.is_object() {
        data = serde_json::json!({"settings":{},"matches":[]});
    }
    if !data.get("matches").map(|m| m.is_array()).unwrap_or(false) {
        data["matches"] = serde_json::json!([]);
    }
    let matches = data["matches"].as_array_mut().unwrap();
    if let Some(id) = entry.get("id").and_then(|v| v.as_str()) {
        matches.retain(|m| m.get("id").and_then(|v| v.as_str()) != Some(id));
    }
    matches.insert(0, entry);
    backup_if_corrupt(&path);
    let _ = fs::create_dir_all(data_dir(&app));
    let _ = fs::write(&path, serde_json::to_string_pretty(&data).unwrap_or_default());
    true
}

#[tauri::command]
fn delete_match(app: tauri::AppHandle, id: String) -> bool {
    let path = data_file(&app);
    if !path.exists() { return false; }
    let mut data = read_data_file(&path);
    if let Some(matches) = data.get_mut("matches").and_then(|m| m.as_array_mut()) {
        let before = matches.len();
        matches.retain(|m| m.get("id").and_then(|v| v.as_str()) != Some(&id));
        let changed = matches.len() != before;
        let _ = fs::write(&path, serde_json::to_string_pretty(&data).unwrap_or_default());
        return changed;
    }
    false
}

#[tauri::command]
fn clear_matches(app: tauri::AppHandle) -> bool {
    let path = data_file(&app);
    if !path.exists() { return true; }
    let mut data = read_data_file(&path);
    if let Some(matches) = data.get_mut("matches").and_then(|m| m.as_array_mut()) { matches.clear(); }
    let _ = fs::write(&path, serde_json::to_string_pretty(&data).unwrap_or_default());
    true
}

#[cfg(target_os = "windows")]
pub(crate) fn open_url_external(url: &str) -> Result<(), String> {
    use std::os::windows::ffi::OsStrExt;
    #[link(name = "shell32")]
    extern "system" {
        fn ShellExecuteW(
            hwnd: *mut core::ffi::c_void,
            operation: *const u16,
            file: *const u16,
            parameters: *const u16,
            directory: *const u16,
            show_cmd: i32,
        ) -> isize;
    }
    let wide = |s: &str| -> Vec<u16> {
        std::ffi::OsStr::new(s)
            .encode_wide()
            .chain(std::iter::once(0))
            .collect()
    };
    let file = wide(url);
    let op = wide("open");
    let result = unsafe {
        ShellExecuteW(
            std::ptr::null_mut(),
            op.as_ptr(),
            file.as_ptr(),
            std::ptr::null(),
            std::ptr::null(),
            1,
        )
    };
    if result > 32 {
        Ok(())
    } else {
        Err(format!("Could not open the browser (ShellExecute returned {result})."))
    }
}

#[cfg(not(target_os = "windows"))]
pub(crate) fn open_url_external(url: &str) -> Result<(), String> {
    std::process::Command::new("xdg-open")
        .arg(url)
        .spawn()
        .map(|_| ())
        .map_err(|e| e.to_string())
}

#[tauri::command]
fn open_external(url: String) {
    let _ = open_url_external(&url);
}

#[tauri::command]
fn get_connection() -> serde_json::Value {
    match read_lockfile() {
        Ok(lock) => serde_json::json!({"connected": true, "port": lock.port, "region": "na", "shard": "na", "puuid": null}),
        Err(e) => serde_json::json!({"connected": false, "port": null, "region": "na", "shard": "na", "puuid": null, "error": e})
    }
}

fn profile_blocking() -> Result<serde_json::Value, String> {
    let (lock, token, entitlement, puuid, region, shard, cv) = ensure_session()?;
    let base_pd = format!("https://pd.{}.a.pvp.net", shard);
    let headers = auth_headers(&token, &entitlement, &cv);
    let agents = fetch_agents();

    // rank via singular endpoint
    let mmr_url = format!("{}/mmr/v1/players/{}", base_pd, puuid);
    let mmr_data = http_get(&mmr_url, &headers).unwrap_or(serde_json::json!({}));
    let latest = mmr_data.get("LatestCompetitiveUpdate").cloned().unwrap_or(serde_json::json!({}));
    let tier = latest.get("TierAfterUpdate").and_then(|v| v.as_u64()).unwrap_or(0) as u32;
    let rr = latest.get("RankedRatingAfterUpdate").and_then(|v| v.as_u64()).unwrap_or(0) as u32;
    let change = latest.get("RankedRatingEarned").and_then(|v| v.as_i64()).unwrap_or(0) as i32;

    // competitiveupdates for wins/games/peak
    let upd_url = format!("{}/mmr/v1/players/{}/competitiveupdates?startIndex=0&endIndex=10&queue=competitive", base_pd, puuid);
    let upd_data = http_get(&upd_url, &headers).unwrap_or(serde_json::json!({}));
    let upd_matches = upd_data.get("Matches").and_then(|v| v.as_array()).cloned().unwrap_or_default();
    let wins = upd_matches.iter().filter(|m| m.get("RankedRatingEarned").and_then(|v| v.as_i64()).unwrap_or(-999) > 0).count() as u32;
    let games_ranked = upd_matches.len() as u32;
    let peak_tier = upd_matches.iter().map(|m| m.get("TierAfterUpdate").and_then(|v| v.as_u64()).unwrap_or(0) as u32).max().unwrap_or(tier);

    let mut rr_by_match: HashMap<String, i64> = HashMap::new();
    for m in &upd_matches {
        if let Some(id) = m.get("MatchID").and_then(|v| v.as_str()) {
            let d = m.get("RankedRatingEarned").and_then(|v| v.as_i64()).unwrap_or(0);
            rr_by_match.insert(id.to_string(), d);
        }
    }
    let mut rr_history: Vec<serde_json::Value> = upd_matches.iter().rev().map(|m| {
        let t = m.get("TierAfterUpdate").and_then(|v| v.as_u64()).unwrap_or(0) as u32;
        let rr = m.get("RankedRatingAfterUpdate").and_then(|v| v.as_u64()).unwrap_or(0) as u32;
        let ch = m.get("RankedRatingEarned").and_then(|v| v.as_i64()).unwrap_or(0);
        serde_json::json!({"tier": t, "rr": rr, "change": ch, "name": rank_name(t)})
    }).collect();
    if rr_history.is_empty() {
        rr_history.push(serde_json::json!({"tier": tier, "rr": rr, "change": 0, "name": rank_name(tier)}));
    }

    // level
    let level_url = format!("{}/account-xp/v1/players/{}", base_pd, puuid);
    let level = http_get(&level_url, &headers).ok().and_then(|d| d.pointer("/Progress/Level").and_then(|v| v.as_u64()).map(|x| x as u32)).unwrap_or(0);

    // name
    let names_url = format!("{}/name-service/v2/players", base_pd);
    let names_data = http_put(&names_url, &serde_json::json!([puuid]), &headers).unwrap_or(serde_json::json!([]));
    let (name, tag) = if let Some(arr) = names_data.as_array() {
        let e = arr.iter().find(|x| x.get("Subject").and_then(|v| v.as_str()) == Some(&puuid));
        (e.and_then(|x| x.get("GameName").and_then(|v| v.as_str())).unwrap_or("").to_string(),
         e.and_then(|x| x.get("TagLine").and_then(|v| v.as_str())).unwrap_or("").to_string())
    } else { ("".to_string(), "".to_string()) };

    // history
    let hist_url = format!("{}/match-history/v1/history/{}?startIndex=0&endIndex=20", base_pd, puuid);
    let hist_data = http_get(&hist_url, &headers).unwrap_or(serde_json::json!({}));
    let ids: Vec<String> = hist_data.get("History").and_then(|h| h.as_array())
        .map(|arr| arr.iter().filter_map(|e| e.get("MatchID").and_then(|v| v.as_str()).map(|s| s.to_string())).collect())
        .unwrap_or_default();

    let mut details_map: HashMap<String, serde_json::Value> = HashMap::new();
    std::thread::scope(|scope| {
        let mut handles = Vec::new();
        for mid in &ids {
            let mid = mid.clone();
            let base = base_pd.clone();
            let hdrs = headers.clone();
            handles.push(scope.spawn(move || {
                let url = format!("{}/match-details/v1/matches/{}", base, mid);
                let res = http_get(&url, &hdrs);
                (mid, res)
            }));
        }
        for h in handles {
            if let Ok((mid, Ok(v))) = h.join() {
                details_map.insert(mid, v);
            }
        }
    });

    let mut history = Vec::new();
    for id in ids {
        if let Some(data) = details_map.remove(&id) {
            let match_info = data.get("matchInfo").cloned().unwrap_or(serde_json::json!({}));
            let completed = match_info.get("isCompleted").and_then(|v| v.as_bool()).unwrap_or(true);
            if !completed {
                continue;
            }
            let players = data.get("players").and_then(|p| p.as_array()).cloned().unwrap_or_default();
            let me = players.iter().find(|p| p.get("subject").and_then(|v| v.as_str()) == Some(&puuid));
            if let Some(me) = me {
                let map_raw = match_info.get("mapId").and_then(|v| v.as_str()).unwrap_or("");
                let map = map_name(map_raw);
                let mode = match_info.get("queueID").and_then(|v| v.as_str()).unwrap_or("unknown").to_string();
                let stats = me.get("stats").cloned().unwrap_or(serde_json::json!({}));
                let kills = stats.get("kills").and_then(|v| v.as_u64()).unwrap_or(0) as u32;
                let deaths = stats.get("deaths").and_then(|v| v.as_u64()).unwrap_or(0) as u32;
                let assists = stats.get("assists").and_then(|v| v.as_u64()).unwrap_or(0) as u32;
                let score = stats.get("score").and_then(|v| v.as_u64()).unwrap_or(0) as u32;
                let rounds = data.get("roundResults").and_then(|r| r.as_array()).cloned().unwrap_or_default();
                let (mut blue, mut red) = (0u32, 0u32);
                let mut head = 0u32; let mut total_hits = 0u32;
                for r in &rounds {
                    if r.get("winningTeam").and_then(|v| v.as_str()) == Some("Blue") { blue += 1; }
                    if r.get("winningTeam").and_then(|v| v.as_str()) == Some("Red") { red += 1; }
                    if let Some(ps) = r.get("playerStats").and_then(|v| v.as_array()) {
                        for p in ps {
                            if p.get("subject").and_then(|v| v.as_str()) != Some(&puuid) { continue; }
                            if let Some(dmg) = p.get("damage").and_then(|v| v.as_array()) {
                                for d in dmg {
                                    let h = d.get("headshots").and_then(|v| v.as_u64()).unwrap_or(0) as u32;
                                    let b = d.get("bodyshots").and_then(|v| v.as_u64()).unwrap_or(0) as u32;
                                    let l = d.get("legshots").and_then(|v| v.as_u64()).unwrap_or(0) as u32;
                                    head += h; total_hits += h + b + l;
                                }
                            }
                        }
                    }
                }
                let my_team = me.get("teamId").and_then(|v| v.as_str()).unwrap_or("Blue").to_string();
                let (rw, rl) = if my_team == "Blue" { (blue, red) } else { (red, blue) };
                let played_rounds = blue + red;
                let total_rounds = played_rounds.max(1);
                let acs_value = if played_rounds == 0 { 0 } else { score / total_rounds };
                let hs = if total_hits > 0 { (head as f64 / total_hits as f64 * 100.0).round() as u32 } else { 0 };
                let start_ms = match_info.get("gameStartMillis").and_then(|v| v.as_u64()).unwrap_or(0);
                let date = if start_ms > 0 { chrono::DateTime::from_timestamp_millis(start_ms as i64).map(|d| d.to_rfc3339()).unwrap_or_default() } else { "".to_string() };
                let agent_id = me.get("characterId").and_then(|v| v.as_str()).unwrap_or("");
                let agent_name = agents.get(agent_id).map(|x| x.0.clone()).unwrap_or_else(|| agent_id.chars().take(8).collect());
                let agent_icon = agents.get(agent_id).map(|x| x.1.clone()).unwrap_or_default();
                let rank_after = me.get("competitiveTier").and_then(|v| v.as_u64()).unwrap_or(0) as u32;

                // Deep line for this match (impact, rating, ADR, KAST) plus
                // placement / MVP for the history row.
                let deep = crate::stats::deep(&data, &puuid);
                let line = deep
                    .get("p")
                    .and_then(|p| p.get(&puuid))
                    .cloned()
                    .unwrap_or(serde_json::json!({}));
                let my_acs = line.get("acs").and_then(|v| v.as_u64()).unwrap_or(0);
                let mut best_acs = 0u64;
                let mut place = 1u32;
                if let Some(pmap) = deep.get("p").and_then(|p| p.as_object()) {
                    for (pu2, v) in pmap {
                        let a = v.get("acs").and_then(|x| x.as_u64()).unwrap_or(0);
                        if a > best_acs {
                            best_acs = a;
                        }
                        let same_team = v.get("team").and_then(|x| x.as_str()) == Some(my_team.as_str());
                        if same_team && pu2 != &puuid && a > my_acs {
                            place += 1;
                        }
                    }
                }
                let is_mvp = my_acs > 0 && my_acs >= best_acs;

                history.push(serde_json::json!({
                    "id": id,
                    "date": date,
                    "map": map,
                    "mode": mode,
                    "agent": agent_name,
                    "agentIcon": agent_icon,
                    "result": if rw > rl { "win" } else { "loss" },
                    "score": format!("{}-{}", rw, rl),
                    "kills": kills,
                    "deaths": deaths,
                    "assists": assists,
                    "acs": acs_value,
                    "hs": hs,
                    "adr": line.get("adr").cloned().unwrap_or(serde_json::json!(0)),
                    "kast": line.get("kast").cloned().unwrap_or(serde_json::json!(0)),
                    "dd": line.get("dd").cloned().unwrap_or(serde_json::json!(0)),
                    "impact": line.get("impact").cloned().unwrap_or(serde_json::json!(0)),
                    "rating": line.get("rating").cloned().unwrap_or(serde_json::json!(0)),
                    "mvp": is_mvp,
                    "placement": place,
                    "rankAfter": rank_after,
                    "rankName": rank_name(rank_after),
                    "roundsWon": rw,
                    "roundsLost": rl,
                    "duration": (match_info.get("gameLengthMillis").and_then(|v| v.as_u64()).unwrap_or(0) / 60000) as u32,
                    "rrChange": rr_by_match.get(&id).cloned().unwrap_or(0),
                    "source": "local"
                }));
            }
        }
    }

    // If the MMR endpoint was unavailable, recover the last known rank from match data.
    let mut tier = tier;
    let mut rr = rr;
    let mut peak_tier = peak_tier;
    if tier == 0 {
        if let Some(latest) = history.first() {
            let t = latest.get("rankAfter").and_then(|v| v.as_u64()).unwrap_or(0) as u32;
            if t > 0 { tier = t; peak_tier = t; }
        }
    }
    let mut rr_history = rr_history;
    if rr_history.len() < 2 {
        let derived: Vec<serde_json::Value> = history.iter().rev().map(|m| {
            let t = m.get("rankAfter").and_then(|v| v.as_u64()).unwrap_or(0) as u32;
            let ch = m.get("rrChange").and_then(|v| v.as_i64()).unwrap_or(0);
            serde_json::json!({"tier": t, "rr": 0, "change": ch, "name": rank_name(t)})
        }).collect();
        if derived.len() >= 2 { rr_history = derived; }
    }
    if rr == 0 && tier > 0 { rr = 0; }

    let games = history.len() as u32;
    let wins_hist = history.iter().filter(|m| m.get("result").and_then(|v| v.as_str()) == Some("win")).count() as u32;
    let kills: u32 = history.iter().filter_map(|m| m.get("kills").and_then(|v| v.as_u64()).map(|x| x as u32)).sum();
    let deaths: u32 = history.iter().filter_map(|m| m.get("deaths").and_then(|v| v.as_u64()).map(|x| x as u32)).sum();
    let acs = if games > 0 { history.iter().filter_map(|m| m.get("acs").and_then(|v| v.as_u64()).map(|x| x as u32)).sum::<u32>() / games } else { 0 };
    let hs = if games > 0 { history.iter().filter_map(|m| m.get("hs").and_then(|v| v.as_u64()).map(|x| x as u32)).sum::<u32>() / games } else { 0 };
    let form: String = history.iter().take(8).map(|m| if m.get("result").and_then(|v| v.as_str()) == Some("win") { "W" } else { "L" }).collect::<Vec<_>>().join("");

    let mut agent_counts: HashMap<String, u32> = HashMap::new();
    for m in &history {
        if let Some(a) = m.get("agent").and_then(|v| v.as_str()) {
            *agent_counts.entry(a.to_string()).or_insert(0) += 1;
        }
    }
    let mut top_agents: Vec<serde_json::Value> = agent_counts.iter().map(|(a, c)| serde_json::json!({"agent": a, "count": c})).collect();
    top_agents.sort_by(|a, b| b.get("count").unwrap().as_u64().cmp(&a.get("count").unwrap().as_u64()));

    let profile = serde_json::json!({
        "puuid": puuid,
        "name": name,
        "tag": tag,
        "level": level,
        "rank": {
            "tier": tier,
            "tierName": rank_name(tier),
            "rr": rr,
            "change": change,
            "wins": wins,
            "games": games_ranked,
            "peakTier": peak_tier
        },
        "stats": {
            "games": games,
            "wins": wins_hist,
            "winRate": if games > 0 { (wins_hist as f64 / games as f64 * 100.0).round() as u32 } else { 0 },
            "kd": if deaths > 0 { (kills as f64 / deaths as f64 * 100.0).round() / 100.0 } else { kills as f64 },
            "acs": acs,
            "hs": hs,
            "form": form,
            "topAgents": top_agents
        },
        "history": history,
        "rrHistory": rr_history
    });
    Ok(profile)
}

fn live_blocking() -> Result<serde_json::Value, String> {
    let (lock, token, entitlement, puuid, region, shard, cv) = ensure_session()?;
    let base_glz = format!("https://glz-{}-1.{}.a.pvp.net", region, shard);
    let base_pd = format!("https://pd.{}.a.pvp.net", shard);
    let headers = auth_headers(&token, &entitlement, &cv);
    let agents = fetch_agents();

    let mut match_id = String::new();
    let mut phase = "in-game".to_string();
    let core_url = format!("{}/core-game/v1/players/{}", base_glz, puuid);
    if let Ok(d) = http_get(&core_url, &headers) {
        if let Some(m) = d.get("MatchID").and_then(|v| v.as_str()) { match_id = m.to_string(); }
    }
    if match_id.is_empty() {
        let pre_url = format!("{}/pregame/v1/players/{}", base_glz, puuid);
        if let Ok(d) = http_get(&pre_url, &headers) {
            if let Some(m) = d.get("MatchID").and_then(|v| v.as_str()) { match_id = m.to_string(); phase = "agent-select".to_string(); }
        }
    }
    if match_id.is_empty() { return Ok(serde_json::json!(null)); }

    let detail_url = if phase == "agent-select" {
        format!("{}/pregame/v1/matches/{}", base_glz, match_id)
    } else {
        format!("{}/core-game/v1/matches/{}", base_glz, match_id)
    };
    let details = http_get(&detail_url, &headers).map_err(|e| e.to_string())?;

    let mut scores = serde_json::Map::new();
    if let Some(teams) = details.get("Teams").and_then(|t| t.as_array()) {
        for t in teams {
            let id = t.get("TeamID").and_then(|v| v.as_str()).unwrap_or("");
            let sc = t.get("Score").and_then(|v| v.as_u64()).unwrap_or(0);
            if !id.is_empty() {
                scores.insert(id.to_string(), serde_json::json!(sc));
            }
        }
    }

    let map_raw = details.get("MapID").and_then(|v| v.as_str()).unwrap_or("");
    let map = map_name(map_raw);
    let mode_raw = details.get("ModeID").and_then(|v| v.as_str()).unwrap_or("");
    let mode = if mode_raw.to_lowercase().contains("deathmatch") { "Deathmatch".to_string() } else if mode_raw.to_lowercase().contains("bomb") { "Competitive".to_string() } else { "".to_string() };

    let players_raw = details.get("Players").and_then(|v| v.as_array()).cloned().unwrap_or_default();
    let puuids: Vec<String> = players_raw.iter().filter_map(|p| p.get("Subject").and_then(|v| v.as_str()).map(|s| s.to_string())).collect();
    let names_data = http_put(&format!("{}/name-service/v2/players", base_pd), &serde_json::json!(puuids), &headers).unwrap_or(serde_json::json!([]));
    let mut name_map: HashMap<String, (String, String)> = HashMap::new();
    if let Some(arr) = names_data.as_array() {
        for e in arr {
            let subj = e.get("Subject").and_then(|v| v.as_str()).unwrap_or("").to_string();
            let gn = e.get("GameName").and_then(|v| v.as_str()).unwrap_or("").to_string();
            let tl = e.get("TagLine").and_then(|v| v.as_str()).unwrap_or("").to_string();
            name_map.insert(subj, (gn, tl));
        }
    }

    // Fetch each player's rank/form in parallel — 10 sequential stat lookups
    // made agent select feel stuck.
    let slots: Vec<Mutex<Option<serde_json::Value>>> =
        (0..players_raw.len()).map(|_| Mutex::new(None)).collect();
    std::thread::scope(|scope| {
        for (i, p) in players_raw.iter().enumerate() {
            let puuid = p.get("Subject").and_then(|v| v.as_str()).unwrap_or("").to_string();
            let agent_id = p.get("CharacterID").and_then(|v| v.as_str()).unwrap_or("").to_string();
            let team = p.get("TeamID").and_then(|v| v.as_str()).unwrap_or("").to_string();
            let (agent_name, agent_icon) = agents
                .get(&agent_id)
                .cloned()
                .unwrap_or_else(|| (agent_id.chars().take(8).collect(), String::new()));
            let (name, tag) = name_map.get(&puuid).cloned().unwrap_or_default();
            let account_level = p
                .get("PlayerIdentity")
                .and_then(|i| i.get("AccountLevel"))
                .and_then(|v| v.as_u64())
                .unwrap_or(0);
            let base = base_pd.clone();
            let hdrs = headers.clone();
            let slot = &slots[i];
            scope.spawn(move || {
                let stats = fetch_lobby_stats_cached(&puuid, &base, &hdrs);
                let smurf = stats.get("smurf").and_then(|v| v.as_bool()).unwrap_or(false);
                let label = if name.is_empty() {
                    "Unknown".to_string()
                } else {
                    format!("{}#{}", name, tag)
                };
                let value = serde_json::json!({
                    "puuid": puuid,
                    "name": name,
                    "tag": tag,
                    "agentId": agent_id,
                    "agent": agent_name,
                    "agentIcon": agent_icon,
                    "accountLevel": account_level,
                    "tier": stats.get("tier").cloned().unwrap_or(serde_json::json!(0)),
                    "tierName": stats.get("tierName").cloned().unwrap_or(serde_json::json!("—")),
                    "team": team,
                    "kills": 0,
                    "deaths": 0,
                    "assists": 0,
                    "score": 0,
                    "isMe": false,
                    "stats": stats,
                    "smurf": smurf,
                    "label": label
                });
                if let Ok(mut g) = slot.lock() {
                    *g = Some(value);
                }
            });
        }
    });
    let mut players: Vec<serde_json::Value> = slots
        .into_iter()
        .filter_map(|m| m.into_inner().ok().flatten())
        .collect();
    for pl in players.iter_mut() {
        let pu = pl.get("puuid").and_then(|v| v.as_str()).unwrap_or("").to_string();
        pl["isMe"] = serde_json::json!(pu == puuid);
    }
    let me = players.iter().find(|p| p.get("isMe").and_then(|v| v.as_bool()).unwrap_or(false)).cloned();

    Ok(serde_json::json!({
        "phase": phase,
        "map": map,
        "mode": mode,
        "matchId": match_id,
        "myTeam": me.as_ref().and_then(|m| m.get("team").and_then(|v| v.as_str())).unwrap_or("").to_string(),
        "players": players,
        "scores": scores,
        "me": me,
        "round": 0
    }))
}

fn history_blocking(count: u32) -> Result<serde_json::Value, String> {
    let profile = profile_blocking()?;
    let mut hist = profile.get("history").and_then(|h| h.as_array()).cloned().unwrap_or_default();
    hist.truncate(count as usize);
    Ok(serde_json::json!(hist))
}

fn match_summary_blocking(id: String) -> Result<serde_json::Value, String> {
    let (lock, token, entitlement, puuid, region, shard, cv) = ensure_session()?;
    let base_pd = format!("https://pd.{}.a.pvp.net", shard);
    let headers = auth_headers(&token, &entitlement, &cv);
    let agents = fetch_agents();
    let data = http_get(&format!("{}/match-details/v1/matches/{}", base_pd, id), &headers).map_err(|e| e.to_string())?;
    let match_info = data.get("matchInfo").cloned().unwrap_or(serde_json::json!({}));
    let players = data.get("players").and_then(|p| p.as_array()).cloned().unwrap_or_default();
    let puuids: Vec<String> = players.iter().filter_map(|p| p.get("subject").and_then(|v| v.as_str()).map(|s| s.to_string())).collect();
    let names_data = http_put(&format!("{}/name-service/v2/players", base_pd), &serde_json::json!(puuids), &headers).unwrap_or(serde_json::json!([]));
    let mut name_map: HashMap<String, (String, String)> = HashMap::new();
    if let Some(arr) = names_data.as_array() {
        for e in arr {
            let subj = e.get("Subject").and_then(|v| v.as_str()).unwrap_or("").to_string();
            let gn = e.get("GameName").and_then(|v| v.as_str()).unwrap_or("").to_string();
            let tl = e.get("TagLine").and_then(|v| v.as_str()).unwrap_or("").to_string();
            name_map.insert(subj, (gn, tl));
        }
    }
    let rounds = data.get("roundResults").and_then(|r| r.as_array()).cloned().unwrap_or_default();
    let mut hs_map: HashMap<String, (u32, u32)> = HashMap::new();
    let mut dmg_map: HashMap<String, u32> = HashMap::new();
    let mut fb_map: HashMap<String, u32> = HashMap::new();
    for round in &rounds {
        for ps in round.get("playerStats").and_then(|v| v.as_array()).cloned().unwrap_or_default() {
            let pu = ps.get("subject").and_then(|v| v.as_str()).unwrap_or("").to_string();
            let entry = hs_map.entry(pu.clone()).or_insert((0, 0));
            if let Some(dmg) = ps.get("damage").and_then(|v| v.as_array()) {
                for d in dmg {
                    let h = d.get("headshots").and_then(|v| v.as_u64()).unwrap_or(0) as u32;
                    let b = d.get("bodyshots").and_then(|v| v.as_u64()).unwrap_or(0) as u32;
                    let l = d.get("legshots").and_then(|v| v.as_u64()).unwrap_or(0) as u32;
                    entry.0 += h;
                    entry.1 += h + b + l;
                    *dmg_map.entry(pu.clone()).or_insert(0) += d.get("damage").and_then(|v| v.as_u64()).unwrap_or(0) as u32;
                }
            }
        }
        // first blood
        let mut earliest = u64::MAX;
        let mut killer: Option<String> = None;
        for ps in round.get("playerStats").and_then(|v| v.as_array()).cloned().unwrap_or_default() {
            for k in ps.get("kills").and_then(|v| v.as_array()).cloned().unwrap_or_default() {
                let t = k.get("roundTime").and_then(|v| v.as_u64()).unwrap_or(u64::MAX);
                if t < earliest { earliest = t; killer = ps.get("subject").and_then(|v| v.as_str()).map(|s| s.to_string()); }
            }
        }
        if let Some(k) = killer { *fb_map.entry(k).or_insert(0) += 1; }
    }
    let blue_rounds = rounds.iter().filter(|r| r.get("winningTeam").and_then(|v| v.as_str()) == Some("Blue")).count() as u32;
    let red_rounds = rounds.iter().filter(|r| r.get("winningTeam").and_then(|v| v.as_str()) == Some("Red")).count() as u32;

    let mut all_players: Vec<serde_json::Value> = players.iter().map(|p| {
        let pu = p.get("subject").and_then(|v| v.as_str()).unwrap_or("").to_string();
        let stats = p.get("stats").cloned().unwrap_or(serde_json::json!({}));
        let team = p.get("teamId").and_then(|v| v.as_str()).unwrap_or("Blue").to_string();
        let h = hs_map.get(&pu).cloned().unwrap_or((0, 0));
        let name_info = name_map.get(&pu).cloned().unwrap_or_default();
        let agent_id = p.get("characterId").and_then(|v| v.as_str()).unwrap_or("");
        let (agent_name, agent_icon) = agents.get(agent_id).cloned().unwrap_or_else(|| (agent_id.chars().take(8).collect(), String::new()));
        let kills = stats.get("kills").and_then(|v| v.as_u64()).unwrap_or(0) as u32;
        let deaths = stats.get("deaths").and_then(|v| v.as_u64()).unwrap_or(0) as u32;
        let assists = stats.get("assists").and_then(|v| v.as_u64()).unwrap_or(0) as u32;
        let score = stats.get("score").and_then(|v| v.as_u64()).unwrap_or(0) as u32;
        let tier = p.get("competitiveTier").and_then(|v| v.as_u64()).unwrap_or(0) as u32;
        serde_json::json!({
            "puuid": pu,
            "name": name_info.0,
            "tag": name_info.1,
            "agent": agent_name,
            "agentIcon": agent_icon,
            "team": team,
            "kills": kills,
            "deaths": deaths,
            "assists": assists,
            "score": score,
            "acs": 0,
            "hs": if h.1 > 0 { (h.0 as f64 / h.1 as f64 * 100.0).round() as u32 } else { 0 },
            "damage": dmg_map.get(&pu).cloned().unwrap_or(0),
            "firstBloods": fb_map.get(&pu).cloned().unwrap_or(0),
            "tier": tier,
            "tierName": rank_name(tier)
        })
    }).collect();

    let played = blue_rounds + red_rounds;
    let total_rounds = played.max(1);
    let deep = crate::stats::deep(&data, &puuid);
    for pl in all_players.iter_mut() {
        let pu = pl.get("puuid").and_then(|v| v.as_str()).unwrap_or("").to_string();
        let score = pl.get("score").and_then(|v| v.as_u64()).unwrap_or(0) as u32;
        pl["acs"] = serde_json::json!(if played == 0 { 0 } else { score / total_rounds });
        if let Some(d) = deep.get("p").and_then(|p| p.get(&pu)) {
            for key in [
                "adr", "dd", "kast", "fb", "fd", "trades", "traded", "clutch", "plants",
                "defuses", "econ", "impact", "rating", "hs", "hsPct", "bsPct", "lsPct",
                "dist", "ace", "flawless", "mk", "kd",
            ] {
                if let Some(v) = d.get(key) {
                    pl[key] = v.clone();
                }
            }
            if let Some(v) = d.get("fb") {
                pl["firstBloods"] = v.clone();
            }
        }
    }

    let map_raw = match_info.get("mapId").and_then(|v| v.as_str()).unwrap_or("");
    let map = map_name(map_raw);
    let my_team = all_players.iter().find(|p| p.get("puuid").and_then(|v| v.as_str()) == Some(&puuid)).and_then(|p| p.get("team").and_then(|v| v.as_str())).unwrap_or("Blue").to_string();
    let my_rounds = if my_team == "Blue" { blue_rounds } else { red_rounds };
    let their_rounds = if my_team == "Blue" { red_rounds } else { blue_rounds };

    let round_list: Vec<serde_json::Value> = rounds.iter().map(|r| {
        let mut site = r.get("plantSite").and_then(|v| v.as_str()).unwrap_or("").to_string();
        if site.is_empty() {
            site = r.get("plantEvents").and_then(|p| p.get("plantSite")).and_then(|v| v.as_str()).unwrap_or("").to_string();
        }
        serde_json::json!({
            "winner": r.get("winningTeam").and_then(|v| v.as_str()).unwrap_or(""),
            "end": r.get("roundResult").and_then(|v| v.as_str()).unwrap_or(""),
            "site": site
        })
    }).collect();

    Ok(serde_json::json!({
        "id": id,
        "map": map,
        "mode": match_info.get("queueID").and_then(|v| v.as_str()).unwrap_or("unknown"),
        "myTeam": my_team,
        "rounds": round_list,
        "deep": deep,
        "won": my_rounds > their_rounds,
        "roundsWon": my_rounds,
        "roundsLost": their_rounds,
        "duration": (match_info.get("gameLengthMillis").and_then(|v| v.as_u64()).unwrap_or(0) / 60000) as u32,
        "start": match_info.get("gameStartMillis").and_then(|v| v.as_u64()).unwrap_or(0),
        "players": all_players,
        "myStats": all_players.iter().find(|p| p.get("puuid").and_then(|v| v.as_str()) == Some(&puuid)).cloned()
    }))
}

fn last_match_blocking() -> Result<serde_json::Value, String> {
    // get most recent match id from history
    let profile = profile_blocking()?;
    let id = profile.get("history").and_then(|h| h.as_array())
        .and_then(|arr| arr.first())
        .and_then(|m| m.get("id").and_then(|v| v.as_str()))
        .map(|s| s.to_string());
    match id {
        Some(i) => match_summary_blocking(i),
        None => Ok(serde_json::json!(null))
    }
}

#[tauri::command]
fn minimize_window(window: tauri::Window) { let _ = window.minimize(); }

#[tauri::command]
fn toggle_maximize_window(window: tauri::Window) -> bool {
    let is_max = window.is_maximized().unwrap_or(false);
    if is_max { let _ = window.unmaximize(); } else { let _ = window.maximize(); }
    !is_max
}

#[tauri::command]
fn is_window_maximized(window: tauri::Window) -> bool {
    window.is_maximized().unwrap_or(false)
}

#[tauri::command]
fn close_window(window: tauri::Window) { let _ = window.close(); }

#[tauri::command]
fn show_notification(app: tauri::AppHandle, title: String, body: String) {
    use tauri_plugin_notification::NotificationExt;
    let _ = app.notification().builder().title(&title).body(&body).show();
}

#[tauri::command]
async fn export_csv(app: tauri::AppHandle) -> Result<bool, String> {
    use tauri_plugin_dialog::DialogExt;
    let matches = {
        let path = data_file(&app);
        if !path.exists() { return Ok(false); }
        let content = fs::read_to_string(&path).unwrap_or_default();
        let data: serde_json::Value = serde_json::from_str(&content).unwrap_or(serde_json::json!({}));
        data.get("matches").and_then(|m| m.as_array()).cloned().unwrap_or_default()
    };
    if matches.is_empty() { return Ok(false); }
    let header = ["date","map","agent","result","score","kills","deaths","assists","acs","queue","notes"];
    let mut lines = vec![header.join(",")];
    for m in &matches {
        let row: Vec<String> = header.iter().map(|k| {
            let v = m.get(*k).map(|x| match x { serde_json::Value::String(s)=>s.clone(), _=>x.to_string() }).unwrap_or_default();
            format!("\"{}\"", v.replace("\"","\"\""))
        }).collect();
        lines.push(row.join(","));
    }
    let csv = lines.join("\n");
    let file = app.dialog().file().add_filter("CSV", &["csv"]).set_file_name("valorant-tracker-matches.csv").blocking_save_file();
    if let Some(fp) = file {
        let p = fp.as_path().map(|x| x.to_path_buf()).ok_or("no path")?;
        fs::write(&p, csv).map_err(|e| e.to_string())?;
        return Ok(true);
    }
    Ok(false)
}

fn target_monitor_bounds(window: &tauri::WebviewWindow) -> Option<(i32, i32, u32, u32)> {
    let monitors = window.available_monitors().ok()?;
    if monitors.is_empty() {
        return None;
    }
    let primary = window.primary_monitor().ok().flatten();
    let mut best: Option<&tauri::Monitor> = None;
    for m in &monitors {
        let is_primary = primary
            .as_ref()
            .map(|p| p.position() == m.position() && p.size() == m.size())
            .unwrap_or(false);
        // On a multi-monitor desk, prefer the non-primary (usually the bigger one).
        if is_primary && monitors.len() > 1 {
            continue;
        }
        let area = m.size().width as u64 * m.size().height as u64;
        let better = match best {
            Some(b) => area > b.size().width as u64 * b.size().height as u64,
            None => true,
        };
        if better {
            best = Some(m);
        }
    }
    let m = best.or_else(|| monitors.first())?;
    Some((m.position().x, m.position().y, m.size().width, m.size().height))
}

/// Place a window on the biggest non-primary display so it never opens on the
/// small screen. `align` is center, top-left, top-right or bottom-left.
fn place_on_target(window: &tauri::WebviewWindow, align: &str) {
    let Some((mx, my, mw, mh)) = target_monitor_bounds(window) else {
        return;
    };
    let Ok(size) = window.outer_size() else {
        return;
    };
    let w = size.width as i32;
    let h = size.height as i32;
    if w <= 0 || h <= 0 {
        return;
    }
    let (x, y) = match align {
        "top-left" => (mx + 24, my + 24),
        "top-right" => (mx + mw as i32 - w - 24, my + 24),
        "bottom-left" => (mx + 24, my + mh as i32 - h - 48),
        _ => (mx + (mw as i32 - w) / 2, my + (mh as i32 - h) / 2),
    };
    let _ = window.set_position(tauri::PhysicalPosition::new(x, y));
}

fn build_overlay_window(app: tauri::AppHandle) {
    if let Some(w) = app.get_webview_window("overlay") {
        let _ = w.show();
        return;
    }
    let built = tauri::WebviewWindowBuilder::new(&app, "overlay", tauri::WebviewUrl::App("overlay.html".into()))
        .title("SPECTRE Overlay")
        .inner_size(440.0, 600.0)
        .transparent(true)
        .decorations(false)
        .always_on_top(true)
        .skip_taskbar(true)
        .resizable(false)
        .build();
    if let Ok(w) = built {
        place_on_target(&w, "top-left");
    }
}

#[tauri::command]
fn show_overlay(app: tauri::AppHandle) -> Result<(), String> {
    std::thread::spawn(move || {
        std::thread::sleep(std::time::Duration::from_millis(150));
        build_overlay_window(app);
    });
    Ok(())
}

#[tauri::command]
fn hide_overlay(app: tauri::AppHandle) -> Result<(), String> {
    if let Some(w) = app.get_webview_window("overlay") {
        let _ = w.close();
    }
    Ok(())
}

fn weapon_stats_blocking(count: u32) -> Result<serde_json::Value, String> {
    let (_lock, token, entitlement, puuid, _region, shard, cv) = ensure_session()?;
    let base_pd = format!("https://pd.{}.a.pvp.net", shard);
    let headers = auth_headers(&token, &entitlement, &cv);
    let limit = count.clamp(1, 20);

    let hist_url = format!("{}/match-history/v1/history/{}?startIndex=0&endIndex={}", base_pd, puuid, limit);
    let hist = http_get_retry(&hist_url, &headers, 3).unwrap_or(serde_json::json!({}));
    let ids: Vec<String> = hist.get("History").and_then(|h| h.as_array())
        .map(|arr| arr.iter().filter_map(|e| e.get("MatchID").and_then(|v| v.as_str()).map(|s| s.to_string())).collect())
        .unwrap_or_default();

    let details = std::sync::Mutex::new(Vec::<serde_json::Value>::new());
    std::thread::scope(|scope| {
        let mut handles = Vec::new();
        for id in &ids {
            let id = id.clone();
            let base = base_pd.clone();
            let hdrs = headers.clone();
            handles.push(scope.spawn(move || {
                let url = format!("{}/match-details/v1/matches/{}", base, id);
                http_get(&url, &hdrs).ok()
            }));
        }
        for h in handles {
            if let Ok(Some(v)) = h.join() {
                if let Ok(mut guard) = details.lock() { guard.push(v); }
            }
        }
    });
    let details = details.into_inner().unwrap_or_default();

    let mut kills_by_weapon: HashMap<String, u32> = HashMap::new();
    let mut total_kills = 0u32;
    for data in &details {
        let rounds = data.get("roundResults").and_then(|r| r.as_array()).cloned().unwrap_or_default();
        for round in &rounds {
            if let Some(stats) = round.get("playerStats").and_then(|v| v.as_array()) {
                for ps in stats {
                    if ps.get("subject").and_then(|v| v.as_str()) != Some(&puuid) { continue; }
                    if let Some(kills) = ps.get("kills").and_then(|v| v.as_array()) {
                        for k in kills {
                            let item = k.get("finishingDamage")
                                .and_then(|f| f.get("damageItem"))
                                .and_then(|v| v.as_str())
                                .unwrap_or("");
                            let key = if item.is_empty() || item == "00000000-0000-0000-0000-000000000000" {
                                "ability".to_string()
                            } else {
                                item.to_string()
                            };
                            *kills_by_weapon.entry(key).or_insert(0) += 1;
                            total_kills += 1;
                        }
                    }
                }
            }
        }
    }

    let mut list: Vec<serde_json::Value> = kills_by_weapon.into_iter()
        .map(|(id, k)| serde_json::json!({ "id": id, "kills": k }))
        .collect();
    list.sort_by(|a, b| {
        b.get("kills").and_then(|v| v.as_u64()).unwrap_or(0)
            .cmp(&a.get("kills").and_then(|v| v.as_u64()).unwrap_or(0))
    });

    Ok(serde_json::json!({
        "weapons": list,
        "total": total_kills,
        "matches": details.len()
    }))
}

/// Rolling baselines over the last N matches for the local player.
///
/// The match report compares each metric in a single game against these
/// averages, and the Agents / Maps pages use the per-agent and per-map slices.
fn baselines_blocking(count: u32) -> Result<serde_json::Value, String> {
    let (_lock, token, entitlement, puuid, _region, shard, cv) = ensure_session()?;
    let base_pd = format!("https://pd.{}.a.pvp.net", shard);
    let headers = auth_headers(&token, &entitlement, &cv);
    let limit = count.clamp(1, 20);
    let agents = fetch_agents();

    let hist_url = format!(
        "{}/match-history/v1/history/{}?startIndex=0&endIndex={}",
        base_pd, puuid, limit
    );
    let hist = http_get_retry(&hist_url, &headers, 3).unwrap_or(serde_json::json!({}));
    let ids: Vec<String> = hist
        .get("History")
        .and_then(|h| h.as_array())
        .map(|arr| {
            arr.iter()
                .filter_map(|e| e.get("MatchID").and_then(|v| v.as_str()).map(|s| s.to_string()))
                .collect()
        })
        .unwrap_or_default();

    let bag = std::sync::Mutex::new(Vec::<(usize, serde_json::Value)>::new());
    std::thread::scope(|scope| {
        let mut handles = Vec::new();
        for (i, id) in ids.iter().enumerate() {
            let id = id.clone();
            let base = base_pd.clone();
            let hdrs = headers.clone();
            handles.push(scope.spawn(move || {
                let url = format!("{}/match-details/v1/matches/{}", base, id);
                (i, http_get(&url, &hdrs).ok())
            }));
        }
        for h in handles {
            if let Ok((i, Some(v))) = h.join() {
                if let Ok(mut g) = bag.lock() {
                    g.push((i, v));
                }
            }
        }
    });
    let mut details = bag.into_inner().unwrap_or_default();
    details.sort_by_key(|(i, _)| *i);

    let mut games: Vec<serde_json::Value> = Vec::new();
    for (_, data) in &details {
        let info = data.get("matchInfo").cloned().unwrap_or(serde_json::json!({}));
        if !info.get("isCompleted").and_then(|v| v.as_bool()).unwrap_or(true) {
            continue;
        }
        let full = stats::deep(data, &puuid);
        let line = full
            .get("p")
            .and_then(|p| p.get(&puuid))
            .cloned()
            .unwrap_or(serde_json::json!(null));
        if !line.is_object() {
            continue;
        }

        let players = data.get("players").and_then(|p| p.as_array()).cloned().unwrap_or_default();
        let me = players
            .iter()
            .find(|p| p.get("subject").and_then(|v| v.as_str()) == Some(&puuid))
            .cloned()
            .unwrap_or(serde_json::json!({}));
        let agent_id = me.get("characterId").and_then(|v| v.as_str()).unwrap_or("");
        let agent_name = agents
            .get(agent_id)
            .map(|x| x.0.clone())
            .unwrap_or_else(|| agent_id.chars().take(8).collect());
        let my_team = me.get("teamId").and_then(|v| v.as_str()).unwrap_or("Blue").to_string();
        let map = map_name(info.get("mapId").and_then(|v| v.as_str()).unwrap_or(""));

        let rounds = data.get("roundResults").and_then(|r| r.as_array()).cloned().unwrap_or_default();
        let mut won = 0u32;
        let mut lost = 0u32;
        for r in &rounds {
            match r.get("winningTeam").and_then(|v| v.as_str()) {
                Some(t) if t == my_team => won += 1,
                Some(_) => lost += 1,
                None => {}
            }
        }

        let mut g = line;
        if let Some(obj) = g.as_object_mut() {
            obj.insert("agent".into(), serde_json::json!(agent_name));
            obj.insert("map".into(), serde_json::json!(map));
            obj.insert("won".into(), serde_json::json!(won > lost));
            obj.insert("rounds".into(), serde_json::json!(rounds.len()));
            obj.insert("mode".into(), serde_json::json!(info.get("queueID").and_then(|v| v.as_str()).unwrap_or("unknown")));
            obj.insert("start".into(), serde_json::json!(info.get("gameStartMillis").and_then(|v| v.as_u64()).unwrap_or(0)));
            obj.insert("id".into(), serde_json::json!(info.get("matchId").and_then(|v| v.as_str()).unwrap_or("")));
            if let Some(roles) = full.get("roles").and_then(|r| r.get(&my_team)) {
                for key in ["atkWon", "atkPlayed", "defWon", "defPlayed"] {
                    if let Some(v) = roles.get(key) {
                        obj.insert(key.to_string(), v.clone());
                    }
                }
            }
        }
        games.push(g);
    }

    Ok(serde_json::json!({
        "matches": games.len(),
        "games": games
    }))
}

// ── agent picks ──────────────────────────────────────────────────────────
// Which of *your* agents actually work on the map you just loaded.

fn picks_cache() -> &'static Mutex<Option<(String, Instant, serde_json::Value)>> {
    static CACHE: std::sync::OnceLock<Mutex<Option<(String, Instant, serde_json::Value)>>> =
        std::sync::OnceLock::new();
    CACHE.get_or_init(|| Mutex::new(None))
}

fn agent_picks_blocking(map: String) -> Result<serde_json::Value, String> {
    let want = map.to_lowercase();
    if let Ok(g) = picks_cache().lock() {
        if let Some((m, at, v)) = g.as_ref() {
            if *m == want && at.elapsed().as_secs() < 180 {
                return Ok(v.clone());
            }
        }
    }
    let profile = profile_blocking()?;
    let hist = profile
        .get("history")
        .and_then(|h| h.as_array())
        .cloned()
        .unwrap_or_default();

    let mut on: HashMap<String, (u32, u32, u32)> = HashMap::new();
    let mut all: HashMap<String, (u32, u32, u32)> = HashMap::new();
    for m in &hist {
        let agent = m.get("agent").and_then(|v| v.as_str()).unwrap_or("");
        if agent.is_empty() {
            continue;
        }
        let won = m.get("result").and_then(|v| v.as_str()) == Some("win");
        let acs = m.get("acs").and_then(|v| v.as_u64()).unwrap_or(0) as u32;
        let e = all.entry(agent.to_string()).or_insert((0, 0, 0));
        e.0 += 1;
        if won { e.1 += 1; }
        e.2 += acs;
        let mm = m.get("map").and_then(|v| v.as_str()).unwrap_or("").to_lowercase();
        if mm == want {
            let e = on.entry(agent.to_string()).or_insert((0, 0, 0));
            e.0 += 1;
            if won { e.1 += 1; }
            e.2 += acs;
        }
    }

    fn rank(src: &HashMap<String, (u32, u32, u32)>, limit: usize) -> Vec<serde_json::Value> {
        let mut v: Vec<serde_json::Value> = src
            .iter()
            .map(|(a, (g, w, acs))| {
                serde_json::json!({
                    "agent": a,
                    "games": g,
                    "wins": w,
                    "wr": if *g > 0 { (*w as f64 / *g as f64 * 100.0).round() as u32 } else { 0 },
                    "acs": if *g > 0 { *acs / *g } else { 0 }
                })
            })
            .collect();
        v.sort_by(|x, y| {
            let xw = x.get("wr").and_then(|v| v.as_u64()).unwrap_or(0);
            let yw = y.get("wr").and_then(|v| v.as_u64()).unwrap_or(0);
            let xg = x.get("games").and_then(|v| v.as_u64()).unwrap_or(0);
            let yg = y.get("games").and_then(|v| v.as_u64()).unwrap_or(0);
            yw.cmp(&xw).then(yg.cmp(&xg))
        });
        v.truncate(limit);
        v
    }

    let out = serde_json::json!({
        "map": map,
        "onMap": rank(&on, 4),
        "overall": rank(&all, 4)
    });
    if let Ok(mut g) = picks_cache().lock() {
        *g = Some((want, Instant::now(), out.clone()));
    }
    Ok(out)
}

// ── stream overlay stats ─────────────────────────────────────────────────

fn stream_stats_blocking() -> Result<serde_json::Value, String> {
    let (_lock, token, entitlement, puuid, _region, shard, cv) = ensure_session()?;
    let base_pd = format!("https://pd.{}.a.pvp.net", shard);
    let headers = auth_headers(&token, &entitlement, &cv);
    let mmr = http_get(&format!("{}/mmr/v1/players/{}", base_pd, puuid), &headers)
        .unwrap_or(serde_json::json!({}));
    let latest = mmr
        .get("LatestCompetitiveUpdate")
        .cloned()
        .unwrap_or(serde_json::json!({}));
    let tier = latest.get("TierAfterUpdate").and_then(|v| v.as_u64()).unwrap_or(0) as u32;
    let rr = latest.get("RankedRatingAfterUpdate").and_then(|v| v.as_u64()).unwrap_or(0) as u32;
    let change = latest.get("RankedRatingEarned").and_then(|v| v.as_i64()).unwrap_or(0);

    let mut form: Vec<&str> = Vec::new();
    let mut wins = 0u32;
    let mut games = 0u32;
    let upd_url = format!(
        "{}/mmr/v1/players/{}/competitiveupdates?startIndex=0&endIndex=8&queue=competitive",
        base_pd, puuid
    );
    if let Ok(upd) = http_get(&upd_url, &headers) {
        if let Some(ms) = upd.get("Matches").and_then(|v| v.as_array()) {
            games = ms.len() as u32;
            for m in ms {
                let earned = m.get("RankedRatingEarned").and_then(|v| v.as_i64()).unwrap_or(0);
                let mv = m.get("CompetitiveMovement").and_then(|v| v.as_str()).unwrap_or("");
                let win = earned > 0
                    || mv.eq_ignore_ascii_case("INCREASED")
                    || mv.eq_ignore_ascii_case("PROMOTED");
                if win { wins += 1; }
                form.push(if win { "W" } else { "L" });
            }
        }
    }
    form.reverse();
    let win_rate = if games > 0 {
        (wins as f64 / games as f64 * 100.0).round() as u32
    } else {
        0
    };
    Ok(serde_json::json!({
        "tier": tier,
        "tierName": rank_name(tier),
        "rr": rr,
        "change": change,
        "wins": wins,
        "games": games,
        "winRate": win_rate,
        "form": form
    }))
}

// ── career: everything the account endpoints expose ──────────────────────

fn career_blocking() -> Result<serde_json::Value, String> {
    let (_lock, token, entitlement, puuid, _region, shard, cv) = ensure_session()?;
    let base_pd = format!("https://pd.{}.a.pvp.net", shard);
    let headers = auth_headers(&token, &entitlement, &cv);

    let mmr = http_get(&format!("{}/mmr/v1/players/{}", base_pd, puuid), &headers)
        .unwrap_or(serde_json::json!({}));
    let xp = http_get(&format!("{}/account-xp/v1/players/{}", base_pd, puuid), &headers)
        .unwrap_or(serde_json::json!({}));
    let contracts = http_get(&format!("{}/contracts/v1/contracts/{}", base_pd, puuid), &headers)
        .unwrap_or(serde_json::json!({}));
    let penalties = http_get(&format!("{}/restrictions/v3/penalties", base_pd), &headers)
        .unwrap_or(serde_json::json!({}));
    let party = http_get(&format!("{}/parties/v1/players/{}", base_pd, puuid), &headers)
        .unwrap_or(serde_json::json!({}));

    let latest = mmr
        .get("LatestCompetitiveUpdate")
        .cloned()
        .unwrap_or(serde_json::json!({}));
    let current_season = latest
        .get("SeasonID")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string();

    let mut acts: Vec<serde_json::Value> = Vec::new();
    if let Some(qs) = mmr
        .pointer("/QueueSkills/competitive/SeasonalInfoBySeasonID")
        .and_then(|v| v.as_object())
    {
        for (sid, info) in qs {
            acts.push(serde_json::json!({
                "seasonId": sid,
                "games": info.get("NumberOfGames").and_then(|v| v.as_u64()).unwrap_or(0),
                "wins": info.get("NumberOfWins").and_then(|v| v.as_u64()).unwrap_or(0),
                "tier": info.get("CompetitiveTier").and_then(|v| v.as_u64()).unwrap_or(0),
                "rr": info.get("RankedRating").and_then(|v| v.as_u64()).unwrap_or(0),
                "winsByTier": info.get("WinsByTier").cloned().unwrap_or(serde_json::json!({})),
                "prestige": info.get("Prestige").cloned().unwrap_or(serde_json::json!({}))
            }));
        }
    }

    let mut queues: Vec<serde_json::Value> = Vec::new();
    if let Some(qs) = mmr.get("QueueSkills").and_then(|v| v.as_object()) {
        for (q, info) in qs {
            let mut games = 0u64;
            let mut wins = 0u64;
            if let Some(si) = info.get("SeasonalInfoBySeasonID").and_then(|v| v.as_object()) {
                for (_, s) in si {
                    games += s.get("NumberOfGames").and_then(|v| v.as_u64()).unwrap_or(0);
                    wins += s.get("NumberOfWins").and_then(|v| v.as_u64()).unwrap_or(0);
                }
            }
            if games > 0 || q == "competitive" {
                queues.push(serde_json::json!({ "queue": q, "games": games, "wins": wins }));
            }
        }
    }
    queues.sort_by(|a, b| {
        b.get("games").and_then(|v| v.as_u64()).unwrap_or(0)
            .cmp(&a.get("games").and_then(|v| v.as_u64()).unwrap_or(0))
    });

    let level = xp.pointer("/Progress/Level").and_then(|v| v.as_u64()).unwrap_or(0);
    let xp_now = xp.pointer("/Progress/XP").and_then(|v| v.as_u64()).unwrap_or(0);
    let mut xp_history: Vec<serde_json::Value> = Vec::new();
    if let Some(arr) = xp.get("History").and_then(|v| v.as_array()) {
        for h in arr.iter().rev().take(10) {
            xp_history.push(serde_json::json!({
                "at": h.get("MatchStart").and_then(|v| v.as_str()).unwrap_or(""),
                "delta": h.get("XPDelta").and_then(|v| v.as_u64()).unwrap_or(0),
                "level": h.pointer("/EndProgress/Level").and_then(|v| v.as_u64()).unwrap_or(0),
                "sources": h.get("XPSources").cloned().unwrap_or(serde_json::json!([]))
            }));
        }
    }

    let mut contract_list: Vec<serde_json::Value> = Vec::new();
    if let Some(arr) = contracts.get("Contracts").and_then(|v| v.as_array()) {
        for c in arr {
            contract_list.push(serde_json::json!({
                "id": c.get("ContractDefinitionID").and_then(|v| v.as_str()).unwrap_or(""),
                "level": c.get("ProgressionLevelReached").and_then(|v| v.as_u64()).unwrap_or(0),
                "xp": c.pointer("/ContractProgression/TotalProgressionEarned").and_then(|v| v.as_u64()).unwrap_or(0)
            }));
        }
    }
    let missions = contracts
        .get("Missions")
        .and_then(|v| v.as_array())
        .cloned()
        .unwrap_or_default();
    let missions_done = missions
        .iter()
        .filter(|m| m.get("Complete").and_then(|v| v.as_bool()).unwrap_or(false))
        .count();

    let penalties_list = penalties
        .get("Penalties")
        .and_then(|v| v.as_array())
        .cloned()
        .unwrap_or_default();

    Ok(serde_json::json!({
        "level": level,
        "xp": xp_now,
        "firstWinAt": xp.get("NextTimeFirstWinAvailable").cloned().unwrap_or(serde_json::json!("")),
        "xpHistory": xp_history,
        "currentSeason": current_season,
        "latest": latest,
        "acts": acts,
        "queues": queues,
        "contracts": contract_list,
        "missions": { "total": missions.len(), "done": missions_done },
        "penalties": penalties_list,
        "party": party.get("CurrentPartyID").cloned().unwrap_or(serde_json::json!("")),
        "leaderboardAnon": mmr.get("IsLeaderboardAnonymized").cloned().unwrap_or(serde_json::json!(false)),
        "derankProtected": mmr.get("DerankProtectedStatus").cloned().unwrap_or(serde_json::json!(""))
    }))
}

// ── store / loadout / friends ────────────────────────────────────────────

fn cost_of(v: &serde_json::Value) -> u64 {
    v.as_object()
        .and_then(|o| o.values().find_map(|x| x.as_u64()))
        .unwrap_or(0)
}

fn store_blocking() -> Result<serde_json::Value, String> {
    let (_lock, token, entitlement, puuid, _region, shard, cv) = ensure_session()?;
    let base_pd = format!("https://pd.{}.a.pvp.net", shard);
    let headers = auth_headers(&token, &entitlement, &cv);
    let data = http_post(
        &format!("{}/store/v3/storefront/{}", base_pd, puuid),
        &serde_json::json!({}),
        &headers,
    )?;

    let daily: Vec<serde_json::Value> = data
        .pointer("/SkinsPanelLayout/SingleItemStoreOffers")
        .and_then(|v| v.as_array())
        .map(|arr| {
            arr.iter()
                .map(|o| {
                    serde_json::json!({
                        "itemId": o.pointer("/Rewards/0/ItemID").and_then(|v| v.as_str()).unwrap_or(""),
                        "price": cost_of(o.get("Cost").unwrap_or(&serde_json::Value::Null))
                    })
                })
                .collect()
        })
        .unwrap_or_default();

    let featured = data
        .pointer("/FeaturedBundle/Bundle")
        .cloned()
        .unwrap_or(serde_json::Value::Null);

    let featured_out = if featured.is_null() {
        serde_json::Value::Null
    } else {
        let items: Vec<serde_json::Value> = featured
            .get("Items")
            .and_then(|v| v.as_array())
            .map(|arr| {
                arr.iter()
                    .map(|i| {
                        serde_json::json!({
                            "itemId": i.pointer("/Item/ItemID").and_then(|v| v.as_str()).unwrap_or(""),
                            "base": i.get("BasePrice").and_then(|v| v.as_u64()).unwrap_or(0),
                            "discounted": i.get("DiscountedPrice").and_then(|v| v.as_u64()).unwrap_or(0)
                        })
                    })
                    .collect()
            })
            .unwrap_or_default();
        serde_json::json!({
            "id": featured.get("ID").cloned().unwrap_or(serde_json::json!("")),
            "bundleId": featured.get("DataAssetID").cloned().unwrap_or(serde_json::json!("")),
            "items": items,
            "base": featured.get("TotalBaseCost").map(cost_of).unwrap_or(0),
            "discounted": featured.get("TotalDiscountedCost").map(cost_of).unwrap_or(0),
            "discount": featured.get("TotalDiscountPercent").cloned().unwrap_or(serde_json::json!(0)),
            "remaining": featured.get("DurationRemainingInSeconds").and_then(|v| v.as_u64()).unwrap_or(0)
        })
    };

    Ok(serde_json::json!({
        "daily": daily,
        "dailyRemaining": data.pointer("/SkinsPanelLayout/SingleItemOffersRemainingDurationInSeconds").and_then(|v| v.as_u64()).unwrap_or(0),
        "featured": featured_out
    }))
}

fn loadout_blocking() -> Result<serde_json::Value, String> {
    let (_lock, token, entitlement, puuid, _region, shard, cv) = ensure_session()?;
    let base_pd = format!("https://pd.{}.a.pvp.net", shard);
    let headers = auth_headers(&token, &entitlement, &cv);
    let data = http_get(
        &format!("{}/personalization/v3/players/{}/playerloadout", base_pd, puuid),
        &headers,
    )?;

    let guns: Vec<serde_json::Value> = data
        .get("Guns")
        .and_then(|v| v.as_array())
        .map(|arr| {
            arr.iter()
                .map(|g| {
                    serde_json::json!({
                        "weaponId": g.get("ID").and_then(|v| v.as_str()).unwrap_or(""),
                        "skinId": g.get("SkinID").and_then(|v| v.as_str()).unwrap_or(""),
                        "levelId": g.get("SkinLevelID").and_then(|v| v.as_str()).unwrap_or(""),
                        "chromaId": g.get("ChromaID").and_then(|v| v.as_str()).unwrap_or(""),
                        "charmId": g.get("CharmID").and_then(|v| v.as_str()).unwrap_or(""),
                        "charmLevelId": g.get("CharmLevelID").and_then(|v| v.as_str()).unwrap_or("")
                    })
                })
                .collect()
        })
        .unwrap_or_default();

    let identity = data.get("Identity").cloned().unwrap_or(serde_json::json!({}));
    let expressions = data
        .get("ActiveExpressions")
        .cloned()
        .unwrap_or(serde_json::json!([]));

    Ok(serde_json::json!({
        "guns": guns,
        "identity": {
            "cardId": identity.get("PlayerCardID").and_then(|v| v.as_str()).unwrap_or(""),
            "titleId": identity.get("PlayerTitleID").and_then(|v| v.as_str()).unwrap_or(""),
            "levelBorderId": identity.get("PreferredLevelBorderID").and_then(|v| v.as_str()).unwrap_or(""),
            "accountLevel": identity.get("AccountLevel").and_then(|v| v.as_u64()).unwrap_or(0),
            "hideLevel": identity.get("HideAccountLevel").and_then(|v| v.as_bool()).unwrap_or(false)
        },
        "expressions": expressions
    }))
}

fn friends_blocking() -> Result<serde_json::Value, String> {
    let lock = read_lockfile()?;
    let base = base_url(&lock);
    let basic = format!(
        "Basic {}",
        base64::Engine::encode(
            &base64::engine::general_purpose::STANDARD,
            format!("riot:{}", lock.password)
        )
    );
    let data = http_get(&format!("{}/chat/v4/friends", base), &[("Authorization", basic)])?;

    let friends: Vec<serde_json::Value> = data
        .get("friends")
        .and_then(|v| v.as_array())
        .map(|arr| {
            arr.iter()
                .map(|f| {
                    let gn = f.get("game_name").and_then(|v| v.as_str()).unwrap_or("");
                    let gt = f.get("game_tag").and_then(|v| v.as_str()).unwrap_or("");
                    serde_json::json!({
                        "puuid": f.get("puuid").and_then(|v| v.as_str()).unwrap_or(""),
                        "name": f.get("name").and_then(|v| v.as_str()).unwrap_or(""),
                        "tag": f.get("tag").and_then(|v| v.as_str()).unwrap_or(""),
                        "gameName": gn,
                        "gameTag": gt,
                        "riotId": if gn.is_empty() { String::new() } else { format!("{}#{}", gn, gt) },
                        "online": f.get("state").and_then(|v| v.as_str()) == Some("online"),
                        "state": f.get("state").and_then(|v| v.as_str()).unwrap_or("offline"),
                        "availability": f.get("availability").and_then(|v| v.as_str()).unwrap_or(""),
                        "note": f.get("note").and_then(|v| v.as_str()).unwrap_or(""),
                        "lastOnline": f.get("last_online_ts").and_then(|v| v.as_i64()).unwrap_or(0),
                        "icon": f.get("icon").and_then(|v| v.as_str()).unwrap_or("")
                    })
                })
                .collect()
        })
        .unwrap_or_default();

    Ok(serde_json::json!({ "friends": friends }))
}

// ── live player stats + party ────────────────────────────────────────────

fn live_stats_cache() -> &'static Mutex<HashMap<String, (Instant, serde_json::Value)>> {
    static C: std::sync::OnceLock<Mutex<HashMap<String, (Instant, serde_json::Value)>>> =
        std::sync::OnceLock::new();
    C.get_or_init(|| Mutex::new(HashMap::new()))
}

fn player_recent_stats(puuid: &str, base_pd: &str, headers: &[(&str, String)]) -> serde_json::Value {
    if let Ok(g) = live_stats_cache().lock() {
        if let Some((at, v)) = g.get(puuid) {
            if at.elapsed().as_secs() < 900 {
                return v.clone();
            }
        }
    }
    let hist_url = format!(
        "{}/match-history/v1/history/{}?startIndex=0&endIndex=5",
        base_pd, puuid
    );
    let hist = http_get_retry(&hist_url, headers, 2).unwrap_or(serde_json::json!({}));
    let ids: Vec<String> = hist
        .get("History")
        .and_then(|h| h.as_array())
        .map(|a| {
            a.iter()
                .filter_map(|e| e.get("MatchID").and_then(|v| v.as_str()).map(|s| s.to_string()))
                .collect()
        })
        .unwrap_or_default();

    let (mut matches, mut wins, mut kills, mut deaths, mut assists) = (0u32, 0u32, 0u32, 0u32, 0u32);
    let (mut rounds, mut kast, mut fb, mut fd, mut clutch) = (0u32, 0u32, 0u32, 0u32, 0u32);
    let (mut acs, mut adr, mut hs, mut damage) = (0u32, 0u32, 0u32, 0u32);

    for id in &ids {
        let url = format!("{}/match-details/v1/matches/{}", base_pd, id);
        let data = match http_get(&url, headers) {
            Ok(d) => d,
            Err(_) => continue,
        };
        let deep = crate::stats::deep(&data, puuid);
        let line = match deep.get("p").and_then(|p| p.get(&puuid)) {
            Some(l) if l.is_object() => l.clone(),
            _ => continue,
        };
        let g = |k: &str| line.get(k).and_then(|v| v.as_u64()).unwrap_or(0) as u32;
        matches += 1;
        kills += g("kills");
        deaths += g("deaths");
        assists += g("assists");
        kast += g("kast");
        fb += g("fb");
        fd += g("fd");
        clutch += g("clutch");
        acs += g("acs");
        adr += g("adr");
        hs += g("hsPct");
        damage += g("dmg");
        rounds += deep.get("played").and_then(|v| v.as_u64()).unwrap_or(0) as u32;
        let my_team = line.get("team").and_then(|v| v.as_str()).unwrap_or("");
        let won = data
            .get("roundResults")
            .and_then(|r| r.as_array())
            .map(|rs| {
                let b = rs.iter().filter(|r| r.get("winningTeam").and_then(|v| v.as_str()) == Some("Blue")).count();
                let rd = rs.iter().filter(|r| r.get("winningTeam").and_then(|v| v.as_str()) == Some("Red")).count();
                if my_team == "Blue" { b > rd } else { rd > b }
            })
            .unwrap_or(false);
        if won { wins += 1; }
    }

    let out = if matches == 0 {
        serde_json::json!({ "puuid": puuid, "matches": 0 })
    } else {
        let m = matches as f64;
        let r = rounds.max(1) as f64;
        serde_json::json!({
            "puuid": puuid,
            "matches": matches,
            "winRate": ((wins as f64 / m) * 100.0).round() as u32,
            "kd": ((kills as f64 / deaths.max(1) as f64) * 100.0).round() / 100.0,
            "kpr": ((kills as f64 / r) * 100.0).round() / 100.0,
            "kast": ((kast as f64 / m)).round() as u32,
            "srv": (100.0 - (deaths as f64 / r) * 100.0).round() as i64,
            "hs": (hs as f64 / m).round() as u32,
            "adr": (adr as f64 / m).round() as u32,
            "acs": (acs as f64 / m).round() as u32,
            "dmg": (damage as f64 / m).round() as u32,
            "fb": fb,
            "fd": fd,
            "clutch": clutch,
            "kills": kills,
            "deaths": deaths,
            "assists": assists
        })
    };

    if let Ok(mut g) = live_stats_cache().lock() {
        if g.len() > 300 {
            g.clear();
        }
        g.insert(puuid.to_string(), (Instant::now(), out.clone()));
    }
    out
}

fn live_stats_blocking(puuids: Vec<String>) -> Result<serde_json::Value, String> {
    let (_lock, token, entitlement, my_puuid, region, shard, cv) = ensure_session()?;
    let base_pd = format!("https://pd.{}.a.pvp.net", shard);
    let base_glz = format!("https://glz-{}-1.{}.a.pvp.net", region, shard);
    let headers = auth_headers(&token, &entitlement, &cv);

    // the local player's party
    let mut party: Vec<String> = Vec::new();
    if let Ok(p) = http_get(&format!("{}/parties/v1/players/{}", base_glz, my_puuid), &headers) {
        let pid = p.get("CurrentPartyID").and_then(|v| v.as_str()).unwrap_or("");
        if !pid.is_empty() && pid != "00000000-0000-0000-0000-000000000000" {
            if let Ok(details) = http_get(&format!("{}/parties/v1/parties/{}", base_glz, pid), &headers) {
                if let Some(members) = details.get("Members").and_then(|v| v.as_array()) {
                    for m in members {
                        let subj = m.get("Subject").and_then(|v| v.as_str()).unwrap_or("");
                        if !subj.is_empty() {
                            party.push(subj.to_string());
                        }
                    }
                }
            }
        }
    }

    let results = std::sync::Mutex::new(Vec::<serde_json::Value>::new());
    std::thread::scope(|scope| {
        for pu in &puuids {
            let pu = pu.clone();
            let base = base_pd.clone();
            let hdrs = headers.clone();
            let slot = &results;
            scope.spawn(move || {
                let v = player_recent_stats(&pu, &base, &hdrs);
                if let Ok(mut g) = slot.lock() {
                    g.push(v);
                }
            });
        }
    });
    let stats = results.into_inner().unwrap_or_default();

    Ok(serde_json::json!({
        "party": party,
        "stats": stats
    }))
}

// ── windows: post-match popup + stream overlay ───────────────────────────

fn pending_post() -> &'static Mutex<String> {
    static P: std::sync::OnceLock<Mutex<String>> = std::sync::OnceLock::new();
    P.get_or_init(|| Mutex::new(String::new()))
}

fn build_postmatch_window(app: tauri::AppHandle) {
    if let Some(w) = app.get_webview_window("postmatch") {
        let _ = w.close();
    }
    let built = tauri::WebviewWindowBuilder::new(
        &app,
        "postmatch",
        tauri::WebviewUrl::App("postmatch.html".into()),
    )
    .title("SPECTRE · Match report")
    .inner_size(540.0, 680.0)
    .transparent(false)
    .decorations(false)
    .always_on_top(true)
    .skip_taskbar(true)
    .resizable(false)
    .build();
    if let Ok(w) = built {
        place_on_target(&w, "center");
    }
}

#[tauri::command]
fn show_postmatch(app: tauri::AppHandle, id: String) -> Result<(), String> {
    if let Ok(mut g) = pending_post().lock() {
        *g = id;
    }
    let h = app.clone();
    std::thread::spawn(move || {
        std::thread::sleep(std::time::Duration::from_millis(150));
        build_postmatch_window(h);
    });
    Ok(())
}

#[tauri::command]
fn pending_postmatch() -> String {
    pending_post().lock().map(|g| g.clone()).unwrap_or_default()
}

#[tauri::command]
fn open_match_in_main(app: tauri::AppHandle, id: String) -> Result<(), String> {
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.show();
        let _ = w.set_focus();
    }
    let _ = app.emit("open-match", id);
    std::thread::spawn(move || {
        std::thread::sleep(std::time::Duration::from_millis(150));
        if let Some(w) = app.get_webview_window("postmatch") {
            let _ = w.close();
        }
    });
    Ok(())
}

fn build_stream_window(app: tauri::AppHandle) {
    if app.get_webview_window("stream").is_some() {
        return;
    }
    let built = tauri::WebviewWindowBuilder::new(
        &app,
        "stream",
        tauri::WebviewUrl::App("stream.html".into()),
    )
    .title("SPECTRE Stream")
    .inner_size(420.0, 132.0)
    .transparent(false)
    .decorations(false)
    .always_on_top(true)
    .skip_taskbar(true)
    .resizable(false)
    .build();
    if let Ok(w) = built {
        place_on_target(&w, "bottom-left");
    }
}

#[tauri::command]
fn show_stream(app: tauri::AppHandle) -> Result<(), String> {
    std::thread::spawn(move || {
        std::thread::sleep(std::time::Duration::from_millis(150));
        build_stream_window(app);
    });
    Ok(())
}

#[tauri::command]
fn hide_stream(app: tauri::AppHandle) {
    if let Some(w) = app.get_webview_window("stream") {
        let _ = w.close();
    }
}

// ── async command wrappers ──────────────────────────────────────────────
// All network work runs on a blocking thread pool so the window never freezes.

#[tauri::command]
async fn get_baselines(count: u32) -> Result<serde_json::Value, String> {
    tauri::async_runtime::spawn_blocking(move || baselines_blocking(count))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn get_agent_picks(map: String) -> Result<serde_json::Value, String> {
    tauri::async_runtime::spawn_blocking(move || agent_picks_blocking(map))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn get_stream_stats() -> Result<serde_json::Value, String> {
    tauri::async_runtime::spawn_blocking(stream_stats_blocking)
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn get_career() -> Result<serde_json::Value, String> {
    tauri::async_runtime::spawn_blocking(career_blocking)
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn get_store() -> Result<serde_json::Value, String> {
    tauri::async_runtime::spawn_blocking(store_blocking)
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn get_loadout() -> Result<serde_json::Value, String> {
    tauri::async_runtime::spawn_blocking(loadout_blocking)
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn get_friends() -> Result<serde_json::Value, String> {
    tauri::async_runtime::spawn_blocking(friends_blocking)
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn get_live_stats(puuids: Vec<String>) -> Result<serde_json::Value, String> {
    tauri::async_runtime::spawn_blocking(move || live_stats_blocking(puuids))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn get_profile(app: tauri::AppHandle) -> Result<serde_json::Value, String> {
    let res = tauri::async_runtime::spawn_blocking(profile_blocking)
        .await
        .map_err(|e| e.to_string())?;

    match res {
        Ok(p) => {
            // remember the last good profile so the dashboard survives a
            // client restart or a signed-out Riot session
            let path = data_file(&app);
            let mut data = if path.exists() { read_data_file(&path) } else { serde_json::json!({}) };
            if !data.is_object() {
                data = serde_json::json!({});
            }
            data["profileCache"] = p.clone();
            data["profileCachedAt"] = serde_json::json!(chrono::Utc::now().to_rfc3339());
            let _ = fs::create_dir_all(data_dir(&app));
            let _ = fs::write(&path, serde_json::to_string_pretty(&data).unwrap_or_default());
            Ok(p)
        }
        Err(e) => {
            let path = data_file(&app);
            let data = read_data_file(&path);
            if let Some(mut cache) = data.get("profileCache").cloned() {
                if cache.is_object() {
                    cache["offline"] = serde_json::json!(true);
                    cache["cachedAt"] = data
                        .get("profileCachedAt")
                        .cloned()
                        .unwrap_or(serde_json::json!(""));
                    return Ok(cache);
                }
            }
            Err(e)
        }
    }
}

#[tauri::command]
async fn get_live() -> Result<serde_json::Value, String> {
    tauri::async_runtime::spawn_blocking(live_blocking)
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn get_history(count: u32) -> Result<serde_json::Value, String> {
    tauri::async_runtime::spawn_blocking(move || history_blocking(count))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn get_match_summary(id: String) -> Result<serde_json::Value, String> {
    tauri::async_runtime::spawn_blocking(move || match_summary_blocking(id))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn get_weapon_stats(count: u32) -> Result<serde_json::Value, String> {
    tauri::async_runtime::spawn_blocking(move || weapon_stats_blocking(count))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn get_last_match() -> Result<serde_json::Value, String> {
    tauri::async_runtime::spawn_blocking(last_match_blocking)
        .await
        .map_err(|e| e.to_string())?
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
#[tauri::command]
fn set_presence(page: String, detail: Option<String>) -> serde_json::Value {
    discord::set_activity(&page, detail.as_deref())
}

#[tauri::command]
fn clear_presence() {
    discord::clear();
}

#[tauri::command]
fn presence_status() -> serde_json::Value {
    discord::status()
}

#[tauri::command]
async fn discord_connect() -> Result<serde_json::Value, String> {
    tauri::async_runtime::spawn_blocking(discord::connect_discord_blocking)
        .await
        .map_err(|e| e.to_string())?
}

pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_shell::init())
        .plugin(tauri_plugin_global_shortcut::Builder::new().build())
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_dialog::init())
        .on_window_event(|window, event| {
            if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                if window.label() == "main" {
                    // read minimize_to_tray from settings
                    let path = window.app_handle().path().app_data_dir().unwrap_or_default().join("tracker-data.json");
                    let minimize = if path.exists() {
                        read_data_file(&path)
                            .get("settings")
                            .and_then(|s| s.get("minimizeToTray"))
                            .and_then(|v| v.as_bool())
                            .unwrap_or(true)
                    } else { true };
                    if minimize {
                        api.prevent_close();
                        let _ = window.hide();
                    }
                }
            }
        })
        .setup(|app| {
            // tray
            let quit = MenuItemBuilder::with_id("quit", "Quit").build(app)?;
            let show = MenuItemBuilder::with_id("show", "Show window").build(app)?;
            let toggle = MenuItemBuilder::with_id("toggle_overlay", "Toggle overlay").build(app)?;
            let menu = MenuBuilder::new(app).items(&[&show, &toggle, &quit]).build()?;
            let _tray = TrayIconBuilder::new()
                .icon(app.default_window_icon().unwrap().clone())
                .menu(&menu)
                .on_menu_event(|app, event| {
                    match event.id().as_ref() {
                        "quit" => app.exit(0),
                        "show" => { if let Some(w) = app.get_webview_window("main") { let _ = w.show(); let _ = w.set_focus(); } }
                        "toggle_overlay" => { let _ = app; }
                        _ => {}
                    }
                })
                .build(app)?;
            // global shortcut
            use tauri_plugin_global_shortcut::{Code, GlobalShortcutExt, Modifiers, Shortcut, ShortcutState};
            let shortcut = Shortcut::new(Some(Modifiers::CONTROL | Modifiers::SHIFT), Code::KeyO);
            let _ = app.global_shortcut().on_shortcut(shortcut, |app, _sc, event| {
                if event.state == ShortcutState::Pressed {
                    if let Some(w) = app.get_webview_window("overlay") {
                        let _ = w.close();
                    } else {
                        let _ = show_overlay(app.clone());
                    }
                }
            });
            let _ = app.global_shortcut().register(shortcut);
            if let Some(w) = app.get_webview_window("main") {
                place_on_target(&w, "center");
            }
            // Discord Rich Presence
            discord::start_heartbeat();
            std::thread::spawn(|| {
                let _ = discord::set_activity("home", None);
            });
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            get_settings, save_settings, get_matches, add_match, delete_match, clear_matches,
            get_library, save_library,
            open_external, get_connection, get_profile, get_live, get_history,
            get_match_summary, get_last_match, get_weapon_stats, get_baselines, get_agent_picks,
            get_stream_stats, get_career, get_store, get_loadout, get_friends, get_live_stats,
            show_postmatch, pending_postmatch, open_match_in_main,
            show_stream, hide_stream, minimize_window, close_window, show_notification,
            toggle_maximize_window, is_window_maximized,
            show_overlay, hide_overlay, export_csv,
            set_presence, clear_presence, presence_status, discord_connect,
            games::detect_games, games::ow_search, games::ow_profile,
            games::fortnite_profile, games::fortnite_shop, games::r6_profile,
            games::cs2_profile, games::dota_profile, games::lol_profile
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
