// Discord Rich Presence for SPECTRE.
//
// Talks the Discord IPC protocol directly over the local named pipe
// (\\.\pipe\discord-ipc-N) so the app needs no extra crates or sidecar.
// Uses the Nyllism Discord application, like the Nyllism launcher.

use serde_json::{json, Value};
use std::ffi::OsStr;
use std::fs::OpenOptions;
use std::io::Write as IoWrite;
use std::os::windows::ffi::OsStrExt;
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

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
