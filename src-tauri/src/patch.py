p = r"lib.rs"
s = open(p, encoding="utf-8").read()
start = s.index("    let players_raw = details.get(\"Players\")")
end = s.index("    let me = players.iter().find(|p| p.get(\"isMe\")")
old = s[start:end]
# read new block from stdin file
new = open(r"newblock.txt", encoding="utf-8").read()
s = s.replace(old, new)
open(p, "w", encoding="utf-8").write(s)
print("done")
PY