//! SPECTRE stat engine.
//!
//! Parses the local Riot match-detail payload (`/match-details/v1/matches/{id}`)
//! and derives the deeper metrics the game itself never shows you: KAST, damage
//! delta, first bloods/deaths, trades, clutches, multikills, economy, plants and
//! defuses, hit distribution, average kill distance and a per-round kill feed.
//!
//! Everything here is computed from real round data. Nothing is estimated from
//! the aggregate scoreboard. Two scores are produced and are *ours*, not Riot's
//! or Tracker's: `impact` (0-500) and `rating` (0-1000). Both are labelled in the
//! UI as SPECTRE formulas.

use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};

#[derive(Default, Clone)]
struct WeaponAcc {
    kills: u32,
    dist: f64,
    dist_n: u32,
}

#[derive(Default, Clone)]
struct PlayerAcc {
    team: String,
    kills: u32,
    deaths: u32,
    assists: u32,
    score: u32,
    dmg: u32,
    taken: u32,
    kast: u32,
    fb: u32,
    fd: u32,
    trades: u32,
    traded: u32,
    clutch: u32,
    plants: u32,
    defuses: u32,
    mk: [u32; 6],
    ace: u32,
    flawless: u32,
    spent: u32,
    hs: u32,
    bs: u32,
    ls: u32,
    dist: f64,
    dist_n: u32,
    weapons: HashMap<String, WeaponAcc>,
}

fn u(v: Option<&Value>) -> u32 {
    v.and_then(|x| x.as_u64()).unwrap_or(0) as u32
}

fn s(v: Option<&Value>) -> String {
    v.and_then(|x| x.as_str()).unwrap_or("").to_string()
}

fn loc_dist(a: &Value, b: &Value) -> f64 {
    let ax = a.get("x").and_then(|v| v.as_f64()).unwrap_or(0.0);
    let ay = a.get("y").and_then(|v| v.as_f64()).unwrap_or(0.0);
    let bx = b.get("x").and_then(|v| v.as_f64()).unwrap_or(0.0);
    let by = b.get("y").and_then(|v| v.as_f64()).unwrap_or(0.0);
    let dx = ax - bx;
    let dy = ay - by;
    (dx * dx + dy * dy).sqrt()
}

fn kill_time(k: &Value) -> i64 {
    // Riot's match-details v1 uses `roundTime`; older/other payloads use the
    // `timeSince...` variants. Accept all of them so a schema change cannot
    // silently zero every timestamp again.
    for key in [
        "roundTime",
        "timeSinceRoundStartMillis",
        "gameTime",
        "timeSinceGameStartMillis",
    ] {
        if let Some(v) = k.get(key).and_then(|v| v.as_i64()) {
            return v;
        }
    }
    0
}

/// Horizontal distance in game units between the killer and the victim of a kill.
fn kill_distance(k: &Value) -> f64 {
    let killer = s(k.get("killer"));
    let mut killer_loc: Option<Value> = None;
    if let Some(locs) = k.get("playerLocations").and_then(|v| v.as_array()) {
        for l in locs {
            if s(l.get("subject")) == killer {
                killer_loc = l.get("location").cloned();
                break;
            }
        }
    }
    match (killer_loc, k.get("victimLocation")) {
        (Some(a), Some(b)) => {
            let d = loc_dist(&a, b);
            if d > 0.0 { d } else { -1.0 }
        }
        _ => -1.0,
    }
}

fn metres(units: f64) -> f64 {
    if units <= 0.0 { 0.0 } else { (units / 100.0 * 10.0).round() / 10.0 }
}

fn impact_score(a: &PlayerAcc, acs: i64, adr: i64, kast: i64) -> i64 {
    let v = 0.50 * acs as f64
        + 0.70 * adr as f64
        + 0.80 * kast as f64
        + 6.0 * a.fb as f64
        - 3.0 * a.fd as f64
        + 4.0 * a.trades as f64
        + 12.0 * a.clutch as f64
        + 4.0 * a.plants as f64
        + 7.0 * a.defuses as f64;
    v.clamp(0.0, 500.0).round() as i64
}

fn spectre_rating(acs: i64, adr: i64, kast: i64, kd: f64) -> i64 {
    let v = 320.0 * ((acs as f64 - 40.0) / 340.0).clamp(0.0, 1.0)
        + 250.0 * ((adr as f64 - 40.0) / 230.0).clamp(0.0, 1.0)
        + 250.0 * ((kast as f64 - 30.0) / 70.0).clamp(0.0, 1.0)
        + 180.0 * ((kd - 0.3) / 1.8).clamp(0.0, 1.0);
    v.clamp(0.0, 1000.0).round() as i64
}

/// Full match breakdown. `me` is the local player's puuid (used for the
/// player list and for nothing else — every player gets the same treatment).
pub fn deep(data: &Value, me: &str) -> Value {
    let players = data
        .get("players")
        .and_then(|v| v.as_array())
        .cloned()
        .unwrap_or_default();
    let rounds = data
        .get("roundResults")
        .and_then(|v| v.as_array())
        .cloned()
        .unwrap_or_default();
    let played = rounds.len() as u32;

    let mut acc: HashMap<String, PlayerAcc> = HashMap::new();
    let mut team_of: HashMap<String, String> = HashMap::new();
    let mut team_n: HashMap<String, u32> = HashMap::new();
    let mut order: Vec<String> = Vec::new();

    for p in &players {
        let pu = s(p.get("subject"));
        if pu.is_empty() {
            continue;
        }
        let mut team = s(p.get("teamId"));
        if team.is_empty() {
            team = "Blue".to_string();
        }
        let st = p.get("stats").cloned().unwrap_or_else(|| json!({}));
        let mut a = PlayerAcc::default();
        a.team = team.clone();
        a.kills = u(st.get("kills"));
        a.deaths = u(st.get("deaths"));
        a.assists = u(st.get("assists"));
        a.score = u(st.get("score"));
        *team_n.entry(team.clone()).or_insert(0) += 1;
        team_of.insert(pu.clone(), team);
        acc.insert(pu.clone(), a);
        order.push(pu);
    }

    let mut rounds_out: Vec<Value> = Vec::new();
    let mut duels: HashMap<(String, String), u32> = HashMap::new();
    let mut atk: HashMap<String, (u32, u32)> = HashMap::new();
    let mut defw: HashMap<String, (u32, u32)> = HashMap::new();

    for (ri, r) in rounds.iter().enumerate() {
        let n = (ri + 1) as u32;
        let winner = s(r.get("winningTeam"));
        let end = s(r.get("roundResult"));
        let mut site = s(r.get("plantSite"));
        if site.is_empty() {
            site = s(r
                .get("plantEvents")
                .and_then(|p| p.get("plantSite")));
        }
        let planter = s(r.get("bombPlanter"));
        let defuser = s(r.get("bombDefuser"));
        // `winningTeamRole` arrives as "Attacker" / "Defender".
        let role_raw = s(r.get("winningTeamRole")).to_lowercase();
        let role = match role_raw.as_str() {
            "attacker" | "attack" | "atk" => "attack".to_string(),
            "defender" | "defense" | "def" => "defense".to_string(),
            _ => String::new(),
        };

        // Attack / defence split. `winningTeamRole` tells us which side the
        // winning team was on, so the losing team was on the other side.
        if !winner.is_empty() && !role.is_empty() {
            let other = if winner == "Blue" { "Red" } else { "Blue" };
            let w_atk = role == "attack";
            let e = if w_atk {
                atk.entry(winner.clone()).or_insert((0, 0))
            } else {
                defw.entry(winner.clone()).or_insert((0, 0))
            };
            e.0 += 1;
            e.1 += 1;
            let e2 = if w_atk {
                defw.entry(other.to_string()).or_insert((0, 0))
            } else {
                atk.entry(other.to_string()).or_insert((0, 0))
            };
            e2.1 += 1;
        }

        let pstats = r
            .get("playerStats")
            .and_then(|v| v.as_array())
            .cloned()
            .unwrap_or_default();

        let mut kills_out: Vec<Value> = Vec::new();
        let mut events: Vec<(i64, String, String)> = Vec::new();
        let mut kill_count: HashMap<String, u32> = HashMap::new();
        let mut assist_count: HashMap<String, u32> = HashMap::new();
        let mut dead: HashSet<String> = HashSet::new();
        let mut deaths: Vec<(i64, String, String)> = Vec::new();
        let mut spent_team: HashMap<String, u32> = HashMap::new();
        let mut load_team: HashMap<String, u32> = HashMap::new();

        for ps in &pstats {
            let pu = s(ps.get("subject"));
            if pu.is_empty() {
                continue;
            }
            let team = team_of.get(&pu).cloned().unwrap_or_default();

            if let Some(e) = ps.get("economy") {
                *spent_team.entry(team.clone()).or_insert(0) += u(e.get("spent"));
                *load_team.entry(team.clone()).or_insert(0) += u(e.get("loadoutValue"));
                if let Some(a) = acc.get_mut(&pu) {
                    a.spent += u(e.get("spent"));
                }
            }

            if let Some(dmgs) = ps.get("damage").and_then(|v| v.as_array()) {
                for d in dmgs {
                    let amount = u(d.get("damage"));
                    let h = u(d.get("headshots"));
                    let b = u(d.get("bodyshots"));
                    let l = u(d.get("legshots"));
                    if let Some(a) = acc.get_mut(&pu) {
                        a.dmg += amount;
                        a.hs += h;
                        a.bs += b;
                        a.ls += l;
                    }
                    let recv = s(d.get("receiver"));
                    if !recv.is_empty() {
                        if let Some(a) = acc.get_mut(&recv) {
                            a.taken += amount;
                        }
                    }
                }
            }

            if let Some(ks) = ps.get("kills").and_then(|v| v.as_array()) {
                for k in ks {
                    let victim = s(k.get("victim"));
                    if victim.is_empty() {
                        continue;
                    }
                    let mut killer = s(k.get("killer"));
                    if killer.is_empty() {
                        killer = pu.clone();
                    }
                    let t = kill_time(k);
                    let weapon = s(k
                        .get("finishingDamage")
                        .and_then(|x| x.get("damageItem")));
                    let dtype = s(k
                        .get("finishingDamage")
                        .and_then(|x| x.get("damageType")));
                    let dist = kill_distance(k);

                    let mut assists: Vec<String> = Vec::new();
                    if let Some(arr) = k.get("assistants").and_then(|v| v.as_array()) {
                        for a in arr {
                            let x = s(Some(a));
                            if !x.is_empty() {
                                *assist_count.entry(x.clone()).or_insert(0) += 1;
                                assists.push(x);
                            }
                        }
                    }

                    *kill_count.entry(killer.clone()).or_insert(0) += 1;
                    dead.insert(victim.clone());
                    deaths.push((t, victim.clone(), killer.clone()));
                    events.push((t, killer.clone(), victim.clone()));
                    *duels.entry((killer.clone(), victim.clone())).or_insert(0) += 1;

                    if let Some(a) = acc.get_mut(&killer) {
                        if dist > 0.0 {
                            a.dist += dist;
                            a.dist_n += 1;
                        }
                        let w = a.weapons.entry(weapon.clone()).or_default();
                        w.kills += 1;
                        if dist > 0.0 {
                            w.dist += dist;
                            w.dist_n += 1;
                        }
                    }

                    kills_out.push(json!({
                        "t": (t as f64 / 100.0).round() / 10.0,
                        "k": killer,
                        "v": victim,
                        "a": assists,
                        "w": weapon,
                        "dt": dtype,
                        "d": metres(dist),
                        "hs": k.get("finishingDamage").and_then(|x| x.get("isHeadshot")).and_then(|v| v.as_bool()).unwrap_or(false)
                    }));
                }
            }
        }

        // first blood / first death
        if let Some((_, killer, victim)) = events.iter().min_by_key(|e| e.0).cloned() {
            if let Some(a) = acc.get_mut(&killer) {
                a.fb += 1;
            }
            if let Some(a) = acc.get_mut(&victim) {
                a.fd += 1;
            }
        }

        // multikills
        for (pu, c) in &kill_count {
            if let Some(a) = acc.get_mut(pu) {
                if *c >= 2 && *c <= 5 {
                    a.mk[*c as usize] += 1;
                }
                if *c >= 5 {
                    a.ace += 1;
                }
            }
        }

        // trades: a death is traded when a teammate kills the killer within 5s
        let mut traded_set: HashSet<String> = HashSet::new();
        for (vt, victim, killer) in &deaths {
            let vteam = team_of.get(victim).cloned().unwrap_or_default();
            let mut trader: Option<String> = None;
            for (kt, tk, tv) in &events {
                if tv != killer {
                    continue;
                }
                let tteam = team_of.get(tk).cloned().unwrap_or_default();
                if tteam != vteam {
                    continue;
                }
                if *kt >= *vt && *kt - *vt <= 5000 {
                    trader = Some(tk.clone());
                    break;
                }
            }
            if let Some(tr) = trader {
                traded_set.insert(victim.clone());
                if let Some(a) = acc.get_mut(victim) {
                    a.traded += 1;
                }
                if let Some(a) = acc.get_mut(&tr) {
                    a.trades += 1;
                }
            }
        }

        // clutch: the first moment a player becomes the last one alive on their
        // team we record how many enemies were still up. If they win the round,
        // that is a real 1vN clutch.
        let mut alive: HashMap<String, bool> = HashMap::new();
        for pu in &order {
            alive.insert(pu.clone(), true);
        }
        let mut alive_n = team_n.clone();
        let mut became_last: HashMap<String, u32> = HashMap::new();
        let mut ev_sorted = events.clone();
        ev_sorted.sort_by_key(|e| e.0);
        for (_t, _k, v) in &ev_sorted {
            if let Some(tm) = team_of.get(v) {
                if let Some(x) = alive_n.get_mut(tm) {
                    *x = x.saturating_sub(1);
                }
            }
            alive.insert(v.clone(), false);
            for (pu, tm) in &team_of {
                if *alive.get(pu).unwrap_or(&false) && !became_last.contains_key(pu) {
                    if alive_n.get(tm).copied().unwrap_or(0) == 1 {
                        let other = if tm == "Blue" { "Red" } else { "Blue" };
                        let e = alive_n.get(other).copied().unwrap_or(0);
                        became_last.insert(pu.clone(), e);
                    }
                }
            }
        }
        for (pu, e) in became_last {
            if e < 1 {
                continue;
            }
            if team_of.get(&pu).map(|t| t == &winner).unwrap_or(false) {
                if let Some(a) = acc.get_mut(&pu) {
                    a.clutch += 1;
                }
            }
        }

        // KAST
        for pu in &order {
            let has_k = kill_count.get(pu).copied().unwrap_or(0) > 0;
            let has_a = assist_count.get(pu).copied().unwrap_or(0) > 0;
            let survived = !dead.contains(pu);
            let traded = traded_set.contains(pu);
            if has_k || has_a || survived || traded {
                if let Some(a) = acc.get_mut(pu) {
                    a.kast += 1;
                }
            }
        }

        // flawless round for the winning side
        if !winner.is_empty() {
            let died: u32 = order
                .iter()
                .filter(|pu| {
                    team_of.get(*pu).map(|t| t == &winner).unwrap_or(false) && dead.contains(*pu)
                })
                .count() as u32;
            if died == 0 {
                for pu in &order {
                    if team_of.get(pu).map(|t| t == &winner).unwrap_or(false) {
                        if let Some(a) = acc.get_mut(pu) {
                            a.flawless += 1;
                        }
                    }
                }
            }
        }

        if !planter.is_empty() {
            if let Some(a) = acc.get_mut(&planter) {
                a.plants += 1;
            }
        }
        if !defuser.is_empty() {
            if let Some(a) = acc.get_mut(&defuser) {
                a.defuses += 1;
            }
        }

        // buy classification per team
        let mut buy = serde_json::Map::new();
        for (tm, total) in &load_team {
            let cnt = team_n.get(tm).copied().unwrap_or(1).max(1);
            let avg = total / cnt;
            let kind = if n == 1 || n == 13 {
                "pistol"
            } else if avg >= 3900 {
                "full"
            } else if avg >= 2400 {
                "force"
            } else {
                "eco"
            };
            buy.insert(tm.clone(), json!(kind));
        }

        rounds_out.push(json!({
            "n": n,
            "w": winner,
            "end": end,
            "site": site,
            "role": role,
            "plant": if planter.is_empty() { Value::Null } else { json!({ "by": planter, "site": site }) },
            "defuse": defuser,
            "buy": Value::Object(buy),
            "spent": spent_team,
            "kills": kills_out
        }));
    }

    // aggregate the per-player numbers
    let mut p_out = serde_json::Map::new();
    for (pu, a) in &acc {
        let r = (played.max(1)) as f64;
        let acs = (a.score as f64 / r).round() as i64;
        let adr = (a.dmg as f64 / r).round() as i64;
        let dd = ((a.dmg as f64 - a.taken as f64) / r).round() as i64;
        let kast = ((a.kast as f64 / r) * 100.0).round() as i64;
        let kd = if a.deaths == 0 {
            a.kills as f64
        } else {
            a.kills as f64 / a.deaths as f64
        };
        let econ = if a.spent == 0 {
            0.0
        } else {
            a.dmg as f64 / (a.spent as f64 / 1000.0)
        };
        let hits = a.hs + a.bs + a.ls;
        let hs_pct = if hits == 0 { 0 } else { (a.hs as f64 / hits as f64 * 100.0).round() as i64 };
        let bs_pct = if hits == 0 { 0 } else { (a.bs as f64 / hits as f64 * 100.0).round() as i64 };
        let ls_pct = if hits == 0 { 0 } else { (a.ls as f64 / hits as f64 * 100.0).round() as i64 };
        let avg_dist = if a.dist_n == 0 { 0.0 } else { metres(a.dist / a.dist_n as f64) };

        let mut weapons: Vec<Value> = a
            .weapons
            .iter()
            .filter(|(id, _)| !id.is_empty())
            .map(|(id, w)| {
                json!({
                    "id": id,
                    "kills": w.kills,
                    "dist": if w.dist_n == 0 { 0.0 } else { metres(w.dist / w.dist_n as f64) }
                })
            })
            .collect();
        weapons.sort_by(|x, y| {
            u(y.get("kills")).cmp(&u(x.get("kills")))
        });

        p_out.insert(
            pu.clone(),
            json!({
                "team": a.team,
                "kills": a.kills,
                "deaths": a.deaths,
                "assists": a.assists,
                "score": a.score,
                "acs": acs,
                "adr": adr,
                "dd": dd,
                "kast": kast,
                "kd": (kd * 100.0).round() / 100.0,
                "fb": a.fb,
                "fd": a.fd,
                "trades": a.trades,
                "traded": a.traded,
                "clutch": a.clutch,
                "plants": a.plants,
                "defuses": a.defuses,
                "mk": a.mk,
                "ace": a.ace,
                "flawless": a.flawless,
                "dmg": a.dmg,
                "taken": a.taken,
                "spent": a.spent,
                "econ": (econ * 10.0).round() / 10.0,
                "hs": hs_pct,
                "hsPct": hs_pct,
                "bsPct": bs_pct,
                "lsPct": ls_pct,
                "dist": avg_dist,
                "impact": impact_score(a, acs, adr, kast),
                "rating": spectre_rating(acs, adr, kast, kd),
                "weapons": weapons
            }),
        );
    }

    // duel matrix, one row per unordered pair
    let mut arms: Vec<Value> = Vec::new();
    let mut seen: HashSet<(String, String)> = HashSet::new();
    for ((x, y), xk) in &duels {
        if seen.contains(&(x.clone(), y.clone())) {
            continue;
        }
        let yk = duels.get(&(y.clone(), x.clone())).copied().unwrap_or(0);
        seen.insert((x.clone(), y.clone()));
        seen.insert((y.clone(), x.clone()));
        arms.push(json!({ "a": x, "b": y, "ak": xk, "bk": yk }));
    }

    // team totals for the report header
    let mut teams = serde_json::Map::new();
    for (tm, cn) in &team_n {
        let mut kills = 0;
        let mut deaths = 0;
        let mut dmg = 0;
        for (_pu, a) in &acc {
            if &a.team != tm {
                continue;
            }
            kills += a.kills;
            deaths += a.deaths;
            dmg += a.dmg;
        }
        teams.insert(
            tm.clone(),
            json!({ "players": cn, "kills": kills, "deaths": deaths, "damage": dmg }),
        );
    }

    let mut roles = serde_json::Map::new();
    for tm in team_n.keys() {
        let (aw, ap) = atk.get(tm).copied().unwrap_or((0, 0));
        let (dw, dp) = defw.get(tm).copied().unwrap_or((0, 0));
        roles.insert(
            tm.clone(),
            json!({
                "atkWon": aw, "atkPlayed": ap,
                "defWon": dw, "defPlayed": dp
            }),
        );
    }

    json!({
        "played": played,
        "rounds": rounds_out,
        "p": Value::Object(p_out),
        "duels": arms,
        "teams": Value::Object(teams),
        "roles": Value::Object(roles),
        "me": me
    })
}

/// Just the local player's line from a match, used to build rolling baselines.
pub fn player_line(data: &Value, me: &str) -> Value {
    let full = deep(data, me);
    full.get("p")
        .and_then(|p| p.get(me))
        .cloned()
        .unwrap_or(Value::Null)
}
