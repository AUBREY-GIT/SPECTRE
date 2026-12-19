// Discord Rich Presence for SPECTRE.
//
// Talks the Discord IPC protocol directly over the local named pipe
// (\\.\pipe\discord-ipc-N) so the app needs no extra crates or sidecar.
// Uses the Nyllism Discord application, like the Nyllism launcher.

use serde_json::{json, Value};
use std::ffi::OsStr;
use std::fs::OpenOptions;
use std::io::{Read, Write as IoWrite};
use std::net::{TcpListener, TcpStream};
use std::os::windows::ffi::OsStrExt;
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

const CLIENT_ID: &str = "1576815896230367332";
const LARGE_IMAGE: &str = "nyllism";
const SITE_URL: &str = "https://nyllism.vercel.app/apps/spectre/";

type Handle = isize;
const INVALID_HANDLE: Handle = -1;

const GENERIC_READ: u32 = 0x8000_0000;
const GENERIC_WRITE: u32 = 0x4000_0000;
const FILE_SHARE_READ: u32 = 0x0000_0001;
const FILE_SHARE_WRITE: u32 = 0x0000_0002;
const OPEN_EXISTING: u32 = 3;

#[link(name = "kernel32")]
extern "system" {
    fn CreateFileW(
        name: *const u16,
        access: u32,
        share: u32,
        sa: *mut core::ffi::c_void,
        creation: u32,
        flags: u32,
        template: Handle,
    ) -> Handle;
    fn WriteFile(h: Handle, buf: *const u8, len: u32, written: *mut u32, ov: *mut core::ffi::c_void) -> i32;
    fn ReadFile(h: Handle, buf: *mut u8, len: u32, read: *mut u32, ov: *mut core::ffi::c_void) -> i32;
    fn PeekNamedPipe(
        h: Handle,
        buf: *mut u8,
        len: u32,
        read: *mut u32,
        avail: *mut u32,
        left: *mut u32,
    ) -> i32;
    fn CloseHandle(h: Handle) -> i32;
}

struct Conn {
    handle: Handle,
    buf: Vec<u8>,
    started: u64,
    last: (String, String),
    plain: bool,
}

static CONN: OnceLock<Mutex<Option<Conn>>> = OnceLock::new();

fn conn() -> &'static Mutex<Option<Conn>> {
    CONN.get_or_init(|| Mutex::new(None))
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

fn log_line(message: &str) {
    let dir = dirs::data_dir()
        .unwrap_or_default()
        .join("com.spectre.valtracker");
    let _ = std::fs::create_dir_all(&dir);
    let path = dir.join("discord-presence.log");
    // keep the log from growing forever
    if std::fs::metadata(&path).map(|m| m.len() > 256 * 1024).unwrap_or(false) {
        let _ = std::fs::remove_file(&path);
    }
    if let Ok(mut f) = OpenOptions::new().create(true).append(true).open(&path) {
        let stamp = chrono::Local::now().format("%Y-%m-%d %H:%M:%S");
        let _ = writeln!(f, "[{stamp}] {message}");
    }
}

fn open_pipe() -> Option<Handle> {
    for i in 0..10 {
        let path = format!(r"\\.\pipe\discord-ipc-{i}");
        let wide: Vec<u16> = OsStr::new(&path).encode_wide().chain(Some(0)).collect();
        let handle = unsafe {
            CreateFileW(
                wide.as_ptr(),
                GENERIC_READ | GENERIC_WRITE,
                FILE_SHARE_READ | FILE_SHARE_WRITE,
                std::ptr::null_mut(),
                OPEN_EXISTING,
                0,
                0,
            )
        };
        if handle != INVALID_HANDLE {
            return Some(handle);
        }
    }
    None
}

fn write_frame(handle: Handle, op: u32, payload: &str) -> bool {
    let bytes = payload.as_bytes();
    let mut frame = Vec::with_capacity(8 + bytes.len());
    frame.extend_from_slice(&op.to_le_bytes());
    frame.extend_from_slice(&(bytes.len() as u32).to_le_bytes());
    frame.extend_from_slice(bytes);
    let mut written = 0u32;
    let ok = unsafe {
        WriteFile(
            handle,
            frame.as_ptr(),
            frame.len() as u32,
            &mut written,
            std::ptr::null_mut(),
        )
    };
    ok != 0 && written as usize == frame.len()
}

fn drain(conn: &mut Conn) -> Vec<(u32, Value)> {
    let mut frames = Vec::new();
    loop {
        let mut avail = 0u32;
        let peek = unsafe {
            PeekNamedPipe(
                conn.handle,
                std::ptr::null_mut(),
                0,
                std::ptr::null_mut(),
                &mut avail,
                std::ptr::null_mut(),
            )
        };
        if peek == 0 || avail == 0 {
            break;
        }
        let mut chunk = vec![0u8; avail as usize];
        let mut read = 0u32;
        let ok = unsafe {
            ReadFile(
                conn.handle,
                chunk.as_mut_ptr(),
                avail,
                &mut read,
                std::ptr::null_mut(),
            )
        };
        if ok == 0 {
            break;
        }
        chunk.truncate(read as usize);
        conn.buf.extend_from_slice(&chunk);
        if read == 0 {
            break;
        }
    }

    loop {
        if conn.buf.len() < 8 {
            break;
        }
        let op = u32::from_le_bytes([conn.buf[0], conn.buf[1], conn.buf[2], conn.buf[3]]);
        let len =
            u32::from_le_bytes([conn.buf[4], conn.buf[5], conn.buf[6], conn.buf[7]]) as usize;
        if conn.buf.len() < 8 + len {
            break;
        }
        let payload: Vec<u8> = conn.buf[8..8 + len].to_vec();
        conn.buf.drain(..8 + len);
        match serde_json::from_slice::<Value>(&payload) {
            Ok(v) => frames.push((op, v)),
            Err(_) => frames.push((op, json!({ "raw": String::from_utf8_lossy(&payload) }))),
        }
    }
    frames
}

fn connect(conn: &mut Option<Conn>) -> Result<(), String> {
    if conn.is_some() {
        return Ok(());
    }
    let handle = open_pipe().ok_or_else(|| "Discord is not running".to_string())?;
    let handshake = json!({ "v": 1, "client_id": CLIENT_ID }).to_string();
    if !write_frame(handle, 0, &handshake) {
        unsafe {
            CloseHandle(handle);
        }
        return Err("Discord handshake could not be written".to_string());
    }
    let mut state = Conn {
        handle,
        buf: Vec::new(),
        started: now_ms(),
        last: (String::new(), String::new()),
        plain: false,
    };
    // Give Discord a moment to answer READY before the first activity.
    std::thread::sleep(Duration::from_millis(120));
    let frames = drain(&mut state);
    if frames
        .iter()
        .any(|(op, v)| *op == 2 || v.get("evt").and_then(|e| e.as_str()) == Some("ERROR"))
    {
        unsafe {
            CloseHandle(handle);
        }
        return Err("Discord rejected the handshake".to_string());
    }
    let user = frames
        .iter()
        .find_map(|(_, v)| {
            v.get("data")
                .and_then(|d| d.get("user"))
                .and_then(|u| u.get("username"))
                .and_then(|n| n.as_str())
                .map(|s| s.to_string())
        })
        .unwrap_or_else(|| "unknown".to_string());
    log_line(&format!("connected via discord-ipc (user: {user})"));
    *conn = Some(state);
    Ok(())
}

fn reset() {
    if let Ok(mut guard) = conn().lock() {
        if let Some(state) = guard.take() {
            unsafe {
                CloseHandle(state.handle);
            }
        }
    }
}

fn activity_payload(details: &str, state_line: &str, started: u64, plain: bool) -> Value {
    let mut activity = json!({
        "details": truncate(details, 128),
        "state": truncate(state_line, 128),
        "timestamps": { "start": started },
        "instance": true,
        "buttons": [{ "label": "SPECTRE on Nyllism", "url": SITE_URL }]
    });
    if !plain {
        activity["assets"] = json!({
            "large_image": LARGE_IMAGE,
            "large_text": "SPECTRE - Valorant companion"
        });
    }
    json!({
        "cmd": "SET_ACTIVITY",
        "args": {
            "pid": std::process::id(),
            "activity": activity
        },
        "nonce": format!("{}-{}", now_ms(), started)
    })
}

fn truncate(text: &str, max: usize) -> String {
    if text.chars().count() <= max {
        return text.to_string();
    }
    text.chars().take(max.saturating_sub(1)).collect::<String>() + "…"
}

fn presence_text(page: &str, detail: Option<&str>) -> (String, String) {
    let detail = detail.map(str::trim).filter(|d| !d.is_empty());
    let pair = |d: &str, s: &str| (d.to_string(), s.to_string());
    match page {
        "hub" => pair("Choosing a game", "SPECTRE multi-game hub"),
        "overwatch" => pair("Tracking Overwatch 2", "Ranks - hero stats - playtime"),
        "fortnite" => pair("Tracking Fortnite", "Battle Royale stats and shop"),
        "r6" => pair("Tracking Rainbow Six Siege", "Ranked boards and operators"),
        "cs2" => pair("Tracking Counter-Strike 2", "Lifetime stats from Steam"),
        "dota" => pair("Tracking Dota 2", "Recent matches from OpenDota"),
        "lol" => pair("Tracking League of Legends", "Local client - ranks - matches"),
        "matches" => pair("Reviewing match history", "SPECTRE - Valorant companion"),
        "detail" => pair(
            "Reading a match report",
            detail.unwrap_or("Rounds, economy, duels"),
        ),
        "live" => pair(
            "Watching a live match",
            detail.unwrap_or("Live scouting - ranks - last 5"),
        ),
        "career" => pair("Checking career stats", "Acts - contracts - missions"),
        "account" => pair("Browsing store and loadout", "Store - skins - friends"),
        "skills" => pair("Analysing playstyle", "Nine skills - win-rate signal"),
        "performance" => pair("Reviewing performance", "Aim - impact - utility"),
        "agents" => pair("Browsing agents", "Abilities and stats"),
        "maps" => pair("Studying maps", "Callouts and layouts"),
        "analytics" => pair("Digging into analytics", "Trends and side splits"),
        "weapons" => pair("Checking weapon stats", "Damage and usage"),
        "compare" => pair("Comparing players", "Head to head"),
        "lineups" => pair("Building lineups", "Personal lineup library"),
        "crosshairs" => pair("In the Crosshair Lab", "Share codes and presets"),
        "database" => pair("Browsing the database", "Agents - weapons - maps"),
        "goals" => pair("Tracking goals", "Targets and progress"),
        "leaderboards" => pair("Checking leaderboards", "Sample data"),
        "social" => pair("On the Nyllism social page", "SPECTRE"),
        "settings" => pair("Tuning SPECTRE", "Settings"),
        _ => pair(
            "In the SPECTRE dashboard",
            "Valorant companion for Nyllism",
        ),
    }
}

fn send(details: &str, state_line: &str) -> Result<(), String> {
    let result = send_inner(details, state_line);
    if result.is_err() {
        // Drop the dead pipe so the next update (or heartbeat) reconnects.
        reset();
    }
    result
}

fn send_inner(details: &str, state_line: &str) -> Result<(), String> {
    let mut guard = conn().lock().map_err(|_| "presence lock failed".to_string())?;
    connect(&mut guard)?;

    let attempt = |guard: &mut Option<Conn>, plain: bool| -> Result<(), String> {
        let state = guard.as_mut().ok_or_else(|| "not connected".to_string())?;
        if state.last == (details.to_string(), state_line.to_string()) && state.plain == plain {
            return Ok(());
        }
        let payload = activity_payload(details, state_line, state.started, plain).to_string();
        if !write_frame(state.handle, 1, &payload) {
            return Err("write failed".to_string());
        }
        std::thread::sleep(Duration::from_millis(40));
        let frames = drain(state);
        for (op, value) in &frames {
            if *op == 2 {
                return Err("Discord closed the connection".to_string());
            }
            if value.get("evt").and_then(|e| e.as_str()) == Some("ERROR") {
                let msg = value
                    .get("data")
                    .and_then(|d| d.get("message"))
                    .and_then(|m| m.as_str())
                    .unwrap_or("Discord rejected the activity");
                return Err(msg.to_string());
            }
        }
        state.last = (details.to_string(), state_line.to_string());
        state.plain = plain;
        Ok(())
    };

    match attempt(&mut guard, false) {
        Ok(()) => {
            log_line(&format!("activity set: {details} | {state_line}"));
            Ok(())
        }
        Err(err) => {
            // A bad image asset shouldn't break presence: retry without assets.
            if !guard.as_ref().map(|c| c.plain).unwrap_or(false) && !err.contains("closed") {
                guard.as_mut().map(|c| c.last = (String::new(), String::new()));
                if attempt(&mut guard, true).is_ok() {
                    log_line(&format!("activity sent without assets ({err})"));
                    return Ok(());
                }
            }
            log_line(&format!("activity failed: {err}"));
            Err(err)
        }
    }
}

pub fn set_activity(page: &str, detail: Option<&str>) -> Value {
    let (details, state_line) = presence_text(page, detail);
    match send(&details, &state_line) {
        Ok(()) => json!({ "ok": true, "connected": true }),
        Err(err) => {
            reset();
            json!({ "ok": false, "connected": false, "error": err })
        }
    }
}

pub fn clear() {
    let mut guard = match conn().lock() {
        Ok(g) => g,
        Err(_) => return,
    };
    if let Some(state) = guard.as_mut() {
        let payload = json!({
            "cmd": "SET_ACTIVITY",
            "args": { "pid": std::process::id(), "activity": Value::Null },
            "nonce": format!("{}-clear", now_ms())
        })
        .to_string();
        let _ = write_frame(state.handle, 1, &payload);
    }
    if let Some(state) = guard.take() {
        unsafe {
            CloseHandle(state.handle);
        }
    }
}

pub fn status() -> Value {
    match conn().lock() {
        Ok(guard) => json!({
            "connected": guard.is_some(),
            "clientId": CLIENT_ID,
            "startedAt": guard.as_ref().map(|c| c.started)
        }),
        Err(_) => json!({ "connected": false, "clientId": CLIENT_ID }),
    }
}

/// Re-send the current activity periodically so the pipe stays healthy and
/// presence survives Discord restarts.
pub fn start_heartbeat() {
    std::thread::spawn(|| loop {
        std::thread::sleep(Duration::from_secs(45));
        let last = conn()
            .lock()
            .ok()
            .and_then(|g| g.as_ref().map(|c| c.last.clone()));
        if let Some((details, state_line)) = last {
            if !details.is_empty() {
                let _ = send(&details, &state_line);
            }
        }
    });
}

/* ═══════════════════════════════════════════════════════════════
   DISCORD CONNECT — real OAuth2 (PKCE) through the Nyllism app
   Opens Discord in the browser, catches the redirect on the
   registered loopback URI (127.0.0.1:47890) and reads the real
   profile + server roles. No client secret, no password stored.
   ═══════════════════════════════════════════════════════════════ */

const OAUTH_GUILD_ID: &str = "1576818671400124477";
const OAUTH_TIER1_ROLE: &str = "1576849366877081710";
const OAUTH_REDIRECT: &str = "http://127.0.0.1:47890/callback";

fn oauth_pct(s: &str) -> String {
    let mut out = String::new();
    for b in s.bytes() {
        match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => out.push(b as char),
            _ => out.push_str(&format!("%{:02X}", b)),
        }
    }
    out
}

fn oauth_decode(s: &str) -> String {
    let bytes = s.as_bytes();
    let mut out: Vec<u8> = Vec::new();
    let mut i = 0;
    while i < bytes.len() {
        match bytes[i] {
            b'+' => {
                out.push(b' ');
                i += 1;
            }
            b'%' if i + 2 < bytes.len() => {
                let h = std::str::from_utf8(&bytes[i + 1..i + 3])
                    .ok()
                    .and_then(|x| u8::from_str_radix(x, 16).ok());
                if let Some(v) = h {
                    out.push(v);
                    i += 3;
                } else {
                    out.push(b'%');
                    i += 1;
                }
            }
            c => {
                out.push(c);
                i += 1;
            }
        }
    }
    String::from_utf8_lossy(&out).to_string()
}

fn oauth_query(target: &str, key: &str) -> Option<String> {
    let q = target.split('?').nth(1)?;
    for pair in q.split('&') {
        if let Some((k, v)) = pair.split_once('=') {
            if k == key {
                return Some(oauth_decode(v));
            }
        }
    }
    None
}

fn oauth_rand(bytes: usize) -> Result<String, String> {
    let mut buf = vec![0u8; bytes];
    getrandom::getrandom(&mut buf).map_err(|e| format!("Could not generate secure random data: {e}"))?;
    Ok(base64::Engine::encode(
        &base64::engine::general_purpose::URL_SAFE_NO_PAD,
        &buf,
    ))
}

fn oauth_challenge(verifier: &str) -> String {
    use sha2::{Digest, Sha256};
    let digest = Sha256::digest(verifier.as_bytes());
    base64::Engine::encode(&base64::engine::general_purpose::URL_SAFE_NO_PAD, digest)
}

fn oauth_html_escape(s: &str) -> String {
    s.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
}

fn oauth_page(ok: bool, title: &str, body: &str) -> String {
    let accent = if ok { "#6ee7a0" } else { "#ff5545" };
    let mark = if ok { "&#10003;" } else { "!" };
    let auto_close = if ok { "true" } else { "false" };
    format!(
        "<!doctype html><html><head><meta charset=\"utf-8\"><title>{title}</title>\
<style>html,body{{height:100%;margin:0}}body{{background:#0b0c0b;color:#eef1ec;font-family:'Segoe UI',system-ui,sans-serif;display:grid;place-items:center}}\
.card{{max-width:460px;margin:24px;padding:34px 36px;border-radius:26px;text-align:center;background:linear-gradient(158deg,rgba(38,46,41,.9),rgba(17,21,18,.96));border:1px solid rgba(238,241,236,.1);box-shadow:0 40px 80px -40px #000}}\
.dot{{width:54px;height:54px;border-radius:18px;margin:0 auto 16px;display:grid;place-items:center;background:radial-gradient(80% 70% at 50% 108%,{accent}55,transparent 66%),#141815;color:{accent};font-size:26px;font-weight:700}}\
h1{{font-size:26px;margin:0 0 8px;letter-spacing:-.02em}}p{{margin:0;color:#aeb8b0;line-height:1.55;font-size:14px}}\
</style></head><body><div class=\"card\"><div class=\"dot\">{mark}</div><h1>{title}</h1><p>{body}</p></div>\
<script>if({auto_close}) setTimeout(function(){{try{{window.close()}}catch(e){{}}}}, 2400);</script></body></html>",
        title = title,
        body = body,
        accent = accent,
        mark = mark,
        auto_close = auto_close
    )
}

fn write_http(stream: &mut TcpStream, status: u16, body: &str) -> std::io::Result<()> {
    let reason = if status == 200 { "OK" } else { "Not Found" };
    let head = format!(
        "HTTP/1.1 {status} {reason}\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: {}\r\nCache-Control: no-store\r\nConnection: close\r\n\r\n",
        body.len()
    );
    stream.write_all(head.as_bytes())?;
    stream.write_all(body.as_bytes())?;
    stream.flush()
}

fn oauth_open_browser(url: &str) -> Result<(), String> {
    crate::open_url_external(url).map_err(|e| format!("Could not open your browser for Discord: {e}"))
}

fn finish_discord_oauth(code: &str, verifier: &str) -> Result<Value, String> {
    let client = reqwest::blocking::Client::builder()
        .timeout(Duration::from_secs(18))
        .build()
        .map_err(|e| e.to_string())?;

    let body = format!(
        "client_id={}&grant_type=authorization_code&code={}&redirect_uri={}&code_verifier={}",
        oauth_pct(CLIENT_ID),
        oauth_pct(code),
        oauth_pct(OAUTH_REDIRECT),
        oauth_pct(verifier)
    );
    let resp = client
        .post("https://discord.com/api/v10/oauth2/token")
        .header("Content-Type", "application/x-www-form-urlencoded")
        .body(body)
        .send()
        .map_err(|e| format!("Could not reach Discord to finish sign-in: {e}"))?;
    let status = resp.status();
    let text = resp.text().unwrap_or_default();
    if !status.is_success() {
        let detail = serde_json::from_str::<Value>(&text)
            .ok()
            .and_then(|v| {
                v.get("error_description")
                    .or_else(|| v.get("error"))
                    .and_then(|x| x.as_str())
                    .map(|s| s.to_string())
            })
            .unwrap_or_else(|| format!("HTTP {}", status.as_u16()));
        return Err(format!("Discord rejected the sign-in: {detail}"));
    }
    let tokens: Value = serde_json::from_str(&text).map_err(|e| e.to_string())?;
    let access = tokens
        .get("access_token")
        .and_then(|v| v.as_str())
        .ok_or_else(|| "Discord did not return an access token.".to_string())?;

    let me_resp = client
        .get("https://discord.com/api/v10/users/@me")
        .bearer_auth(access)
        .send()
        .map_err(|e| format!("Could not read your Discord profile: {e}"))?;
    if !me_resp.status().is_success() {
        return Err(format!(
            "Discord profile request failed (HTTP {}).",
            me_resp.status().as_u16()
        ));
    }
    let me: Value = me_resp.json().map_err(|e| e.to_string())?;
    let id = me.get("id").and_then(|v| v.as_str()).unwrap_or("").to_string();
    let username = me.get("username").and_then(|v| v.as_str()).unwrap_or("").to_string();
    let global = me
        .get("global_name")
        .and_then(|v| v.as_str())
        .filter(|s| !s.is_empty())
        .map(|s| s.to_string());
    let avatar_hash = me
        .get("avatar")
        .and_then(|v| v.as_str())
        .filter(|s| !s.is_empty())
        .map(|s| s.to_string());
    let avatar = match &avatar_hash {
        Some(h) => {
            let ext = if h.starts_with("a_") { "gif" } else { "png" };
            format!("https://cdn.discordapp.com/avatars/{id}/{h}.{ext}?size=128")
        }
        None => {
            let idx = id.parse::<u64>().map(|n| (n >> 22) % 6).unwrap_or(0);
            format!("https://cdn.discordapp.com/embed/avatars/{idx}.png")
        }
    };

    // Server membership + roles (guilds.members.read). 404 = not in the server.
    let mut in_guild = false;
    let mut roles: Vec<String> = vec![];
    if let Ok(gm) = client
        .get(format!(
            "https://discord.com/api/v10/users/@me/guilds/{OAUTH_GUILD_ID}/member"
        ))
        .bearer_auth(access)
        .send()
    {
        if gm.status().is_success() {
            in_guild = true;
            if let Ok(v) = gm.json::<Value>() {
                if let Some(arr) = v.get("roles").and_then(|r| r.as_array()) {
                    for r in arr {
                        if let Some(s) = r.as_str() {
                            roles.push(s.to_string());
                        }
                    }
                }
            }
        }
    }
    let tier1 = roles.iter().any(|r| r == OAUTH_TIER1_ROLE);
    let display_name = global.clone().unwrap_or_else(|| username.clone());
    Ok(json!({
        "id": id,
        "username": username,
        "globalName": global,
        "displayName": display_name,
        "avatar": avatar,
        "inGuild": in_guild,
        "roles": roles,
        "tier1": tier1,
        "connectedAt": chrono::Utc::now().to_rfc3339(),
        "source": "Discord OAuth2"
    }))
}

pub fn connect_discord_blocking() -> Result<Value, String> {
    let verifier = oauth_rand(32)?;
    let challenge = oauth_challenge(&verifier);
    let state = oauth_rand(16)?;

    let listener = TcpListener::bind(("127.0.0.1", 47890)).map_err(|e| {
        if e.kind() == std::io::ErrorKind::AddrInUse {
            "Port 47890 is already in use — another Nyllism Discord sign-in is open. Close it and try again.".to_string()
        } else {
            format!("Could not start the Discord sign-in listener: {e}")
        }
    })?;
    listener.set_nonblocking(true).map_err(|e| e.to_string())?;

    let authorize = format!(
        "https://discord.com/oauth2/authorize?response_type=code&client_id={}&scope={}&code_challenge={}&code_challenge_method=S256&state={}&redirect_uri={}&prompt=consent",
        CLIENT_ID,
        oauth_pct("identify guilds.members.read"),
        oauth_pct(&challenge),
        oauth_pct(&state),
        oauth_pct(OAUTH_REDIRECT)
    );
    oauth_open_browser(&authorize)?;

    let deadline = Instant::now() + Duration::from_secs(300);
    loop {
        if Instant::now() > deadline {
            return Err("Discord sign-in timed out. Try again.".into());
        }
        match listener.accept() {
            Ok((mut stream, _)) => {
                let _ = stream.set_read_timeout(Some(Duration::from_secs(3)));
                let _ = stream.set_write_timeout(Some(Duration::from_secs(3)));
                let mut buf = [0u8; 8192];
                let n = stream.read(&mut buf).unwrap_or(0);
                let req = String::from_utf8_lossy(&buf[..n]).to_string();
                let first = req.lines().next().unwrap_or("");
                let target = first.split_whitespace().nth(1).unwrap_or("");
                let path = target.split('?').next().unwrap_or("");
                if path != "/callback" {
                    let _ = write_http(&mut stream, 404, "Not found");
                    continue;
                }
                if let Some(err) = oauth_query(target, "error") {
                    let _ = write_http(
                        &mut stream,
                        200,
                        &oauth_page(false, "Discord sign-in cancelled", "You can close this tab and try again from SPECTRE."),
                    );
                    return Err(if err == "access_denied" {
                        "Discord sign-in was cancelled.".to_string()
                    } else {
                        format!("Discord sign-in was cancelled or denied ({err}).")
                    });
                }
                let got_code = oauth_query(target, "code").unwrap_or_default();
                let returned_state = oauth_query(target, "state").unwrap_or_default();
                if got_code.is_empty() || returned_state != state {
                    let _ = write_http(
                        &mut stream,
                        200,
                        &oauth_page(false, "Sign-in could not be verified", "Close this tab and start Connect Discord again."),
                    );
                    return Err("Discord sign-in could not be verified. Try again.".into());
                }
                match finish_discord_oauth(&got_code, &verifier) {
                    Ok(profile) => {
                        let name = profile
                            .get("displayName")
                            .and_then(|v| v.as_str())
                            .unwrap_or("Your account");
                        let msg = format!(
                            "{} is connected to SPECTRE. Return to the app — this tab will close itself.",
                            oauth_html_escape(name)
                        );
                        let _ = write_http(
                            &mut stream,
                            200,
                            &oauth_page(true, "Discord connected", &msg),
                        );
                        return Ok(profile);
                    }
                    Err(err) => {
                        let _ = write_http(
                            &mut stream,
                            200,
                            &oauth_page(false, "Discord sign-in failed", "Return to SPECTRE and check the message there."),
                        );
                        return Err(err);
                    }
                }
            }
            Err(e) if e.kind() == std::io::ErrorKind::WouldBlock => {
                std::thread::sleep(Duration::from_millis(45));
            }
            Err(e) => return Err(format!("Discord sign-in listener failed: {e}")),
        }
    }
}
