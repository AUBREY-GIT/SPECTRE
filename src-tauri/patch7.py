p = r"src\lib.rs"
s = open(p, encoding="utf-8").read()

# retry helper after http_put
anchor = '''fn ensure_session() -> Result<(Lockfile, String, String, String, String, String, String), String> {'''
helper = '''fn http_get_retry(url: &str, headers: &[(&str, String)], attempts: u32) -> Result<serde_json::Value, String> {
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

''' + anchor
assert anchor in s
s = s.replace(anchor, helper, 1)

# use retry for the rank endpoints
old_mmr = '''    let mmr_url = format!("{}/mmr/v1/players/{}", base_pd, puuid);
    let mmr_data = http_get(&mmr_url, &headers).unwrap_or(serde_json::json!({}));'''
new_mmr = '''    let mmr_url = format!("{}/mmr/v1/players/{}", base_pd, puuid);
    let mmr_data = http_get_retry(&mmr_url, &headers, 3).unwrap_or(serde_json::json!({}));'''
assert old_mmr in s
s = s.replace(old_mmr, new_mmr)

old_upd = '''    let upd_data = http_get(&upd_url, &headers).unwrap_or(serde_json::json!({}));'''
new_upd = '''    let upd_data = http_get_retry(&upd_url, &headers, 3).unwrap_or(serde_json::json!({}));'''
assert old_upd in s
s = s.replace(old_upd, new_upd)

# lobby stats retry too
old_lobby = '''    let mmr_data = http_get(&mmr_url, headers).unwrap_or(serde_json::json!({}));'''
new_lobby = '''    let mmr_data = http_get_retry(&mmr_url, headers, 2).unwrap_or(serde_json::json!({}));'''
assert old_lobby in s
s = s.replace(old_lobby, new_lobby)

open(p, "w", encoding="utf-8").write(s)
print("patched")
