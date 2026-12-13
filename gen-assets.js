const fs = require('fs');

const out = {
  tiers: [], agents: {}, maps: {}, weapons: {}, seasons: {}, contracts: {},
  skins: {}, bundles: {}, cards: {}, titles: {}, buddies: {}, sprays: {}
};
const base = 'https://media.valorant-api.com/competitivetiers/03621f52-342b-cf4e-4f86-9350a49c6d04';

const clean = (v) => String(v || '')
  .replace(/<[^>]*>/g, '')
  .replace(/&nbsp;/g, ' ')
  .replace(/&amp;/g, '&')
  .replace(/\s+/g, ' ')
  .trim();
const r1 = (v) => Math.round((Number(v) || 0) * 10) / 10;

async function api(path) {
  for (let i = 0; i < 4; i++) {
    try {
      const r = await fetch('https://valorant-api.com' + path);
      if (r.ok) {
        const text = await r.text();
        if (text) return JSON.parse(text);
      }
    } catch (e) { /* retry */ }
    await new Promise((res) => setTimeout(res, 700));
  }
  console.warn('asset fetch failed:', path);
  return null;
}

out.tiers.push({ id: 0, name: 'Unranked', color: '#656C78', icon: null, small: null });
out.tiers.push({ id: 1, name: 'Unranked', color: '#656C78', icon: null, small: null });
out.tiers.push({ id: 2, name: 'Unranked', color: '#656C78', icon: null, small: null });
const groups = [
  ['Iron', '#6d6f72', 3], ['Bronze', '#a97142', 6], ['Silver', '#b6bcc2', 9], ['Gold', '#e6c25c', 12],
  ['Platinum', '#59c3d1', 15], ['Diamond', '#b489ff', 18], ['Ascendant', '#4ed67a', 21], ['Immortal', '#ff5b6e', 24]
];
for (const [g, c, start] of groups) {
  for (let i = 0; i < 3; i++) {
    out.tiers.push({
      id: start + i, name: `${g} ${i + 1}`, color: c,
      icon: `${base}/${start + i}/largeicon.png`,
      small: `${base}/${start + i}/smallicon.png`
    });
  }
}
out.tiers.push({ id: 27, name: 'Radiant', color: '#fff6a8', icon: `${base}/27/largeicon.png`, small: `${base}/27/smallicon.png` });

async function main() {
  const agents = await api('/v1/agents');
  for (const a of (agents && agents.data) || []) {
    if (!a.isPlayableCharacter) continue;
    out.agents[a.uuid] = {
      n: a.displayName, i: a.displayIcon, f: a.fullPortrait,
      r: a.role ? a.role.displayName : '', g: a.backgroundGradientColors || [],
      d: clean(a.description),
      ab: (a.abilities || []).filter((x) => x && x.displayName).map((x) => ({
        s: x.slot || '', n: x.displayName, d: clean(x.description), i: x.displayIcon || ''
      }))
    };
  }

  const maps = await api('/v1/maps');
  for (const m of (maps && maps.data) || []) {
    const code = String(m.mapUrl || '').split('/').filter(Boolean).pop();
    if (!code) continue;
    out.maps[code] = {
      n: m.displayName,
      s: m.splash,
      l: m.listViewIcon,
      co: (m.callouts || []).map((c) => ({
        n: c.regionName, r: c.superRegionName,
        x: Math.round(c.location ? c.location.x : 0),
        y: Math.round(c.location ? c.location.y : 0)
      }))
    };
  }

  const weapons = await api('/v1/weapons');
  for (const w of (weapons && weapons.data) || []) {
    const ws = w.weaponStats || {};
    const shop = w.shopData || {};
    const range = (ws.damageRanges && ws.damageRanges[0]) || {};
    out.weapons[w.uuid] = {
      n: w.displayName,
      i: w.displayIcon,
      cat: shop.categoryText || w.category || '',
      cost: shop.cost != null ? shop.cost : 0,
      fire: ws.fireRate || 0,
      mag: ws.magazineSize || 0,
      reload: ws.reloadTimeSeconds || 0,
      equip: ws.equipTimeSeconds || 0,
      head: r1(range.headDamage),
      body: r1(range.bodyDamage),
      leg: r1(range.legDamage),
      ranges: (ws.damageRanges || []).map((r) => ({
        s: Math.round(r.rangeStartMeters || 0),
        e: Math.round(r.rangeEndMeters || 0),
        h: r1(r.headDamage), b: r1(r.bodyDamage), l: r1(r.legDamage)
      }))
    };
    // weapon skins carry their own levels/chromas, which is what the store and
    // loadout reference by UUID.
    for (const sk of w.skins || []) {
      if (!sk.uuid || !sk.displayName) continue;
      out.skins[sk.uuid] = {
        n: sk.displayName,
        i: sk.displayIcon || (sk.chromas && sk.chromas[0] ? sk.chromas[0].fullRender : ''),
        l: (sk.levels || []).map((x) => x.uuid),
        c: (sk.chromas || []).map((x) => x.uuid)
      };
    }
  }

  const seasons = await api('/v1/seasons');
  for (const s of (seasons && seasons.data) || []) {
    out.seasons[s.uuid] = {
      n: s.displayName,
      t: s.type,
      s: s.startTime ? Date.parse(s.startTime) : 0,
      p: s.parentUuid || null
    };
  }

  const contracts = await api('/v1/contracts');
  for (const c of (contracts && contracts.data) || []) {
    const rel = c.content || {};
    out.contracts[c.uuid] = {
      n: c.displayName,
      a: rel.relationType === 'Agent' ? rel.relationUuid : null
    };
  }

  const bundles = await api('/v1/bundles');
  for (const b of (bundles && bundles.data) || []) {
    out.bundles[b.uuid] = { n: b.displayName, i: b.displayIcon2 || b.displayIcon };
  }

  const cards = await api('/v1/playercards');
  for (const c of (cards && cards.data) || []) {
    out.cards[c.uuid] = { n: c.displayName, i: c.smallArt || c.displayIcon, w: c.wideArt };
  }

  const titles = await api('/v1/playertitles');
  for (const t of (titles && titles.data) || []) {
    out.titles[t.uuid] = t.titleText || t.displayName;
  }

  const buddies = await api('/v1/buddies');
  for (const b of (buddies && buddies.data) || []) {
    out.buddies[b.uuid] = { n: b.displayName, i: b.displayIcon };
  }

  const sprays = await api('/v1/sprays');
  for (const s of (sprays && sprays.data) || []) {
    out.sprays[s.uuid] = { n: s.displayName, i: s.fullIcon || s.displayIcon };
  }

  fs.writeFileSync('src/assets.json', JSON.stringify(out), 'utf8');
  console.log(
    'tiers', out.tiers.length,
    'agents', Object.keys(out.agents).length,
    'maps', Object.keys(out.maps).length,
    'weapons', Object.keys(out.weapons).length,
    'skins', Object.keys(out.skins).length,
    'bundles', Object.keys(out.bundles).length,
    'cards', Object.keys(out.cards).length,
    'titles', Object.keys(out.titles).length,
    'buddies', Object.keys(out.buddies).length,
    'sprays', Object.keys(out.sprays).length,
    'seasons', Object.keys(out.seasons).length,
    'contracts', Object.keys(out.contracts).length,
    'size', Math.round(fs.statSync('src/assets.json').size / 1024) + 'KB'
  );
}
main().catch((e) => { console.error(e); process.exit(1); });
