'use strict';

/* ── appended module: skills, analytics, weapons, compare, goals, accounts ── */

const NYLLISM_BASE = 'https://nyllism.vercel.app';

/* ═════════ SKILL OVERVIEW (radar) ═════════ */
let skillsAskedDeep = false;

function stdDev(list) {
  const m = list.reduce((a, b) => a + b, 0) / Math.max(1, list.length);
  return Math.sqrt(list.reduce((a, b) => a + (b - m) ** 2, 0) / Math.max(1, list.length));
}

function correlateSkill(games, raw) {
  const vals = games.map((g) => ({ v: Number(raw(g)) || 0, w: !!g.won }));
  if (vals.length < 4) return null;
  const sorted = vals.map((x) => x.v).sort((a, b) => a - b);
  const med = sorted[Math.floor(sorted.length / 2)];
  const hi = vals.filter((x) => x.v >= med);
  const lo = vals.filter((x) => x.v < med);
  if (!hi.length || !lo.length) return null;
  const hiWr = Math.round((hi.filter((x) => x.w).length / hi.length) * 100);
  const loWr = Math.round((lo.filter((x) => x.w).length / lo.length) * 100);
  return { hiWr, loWr, delta: hiWr - loWr, nHi: hi.length, nLo: lo.length };
}

function computeSkills() {
  const deep = (typeof DEEP_INDEX !== 'undefined' && DEEP_INDEX && DEEP_INDEX.list) ? DEEP_INDEX.list : null;
  const games = deep && deep.length >= 3 ? deep : null;
  const h = history();
  const avgOf = (list, k) => list.reduce((a, g) => a + (Number(g[k]) || 0), 0) / Math.max(1, list.length);

  if (games) {
    const per = (g) => ({
      hs: Number(g.hs) || 0, adr: Number(g.adr) || 0, acs: Number(g.acs) || 0,
      dd: Number(g.dd) || 0, fb: Number(g.fb) || 0, fd: Number(g.fd) || 0,
      trades: Number(g.trades) || 0, assists: Number(g.assists) || 0,
      clutch: Number(g.clutch) || 0, plants: Number(g.plants) || 0,
      defuses: Number(g.defuses) || 0, econ: Number(g.econ) || 0,
      deaths: Number(g.deaths) || 0, rounds: Math.max(1, Number(g.rounds) || 24)
    });
    const A = (k) => avgOf(games, k);
    const hs = A('hs'), adr = A('adr'), acs = A('acs'), dd = A('dd'), kast = A('kast');
    const fb = A('fb'), fd = A('fd'), trades = A('trades'), assists = A('assists');
    const clutch = A('clutch'), plants = A('plants') + A('defuses'), econ = A('econ');
    const deaths = Math.max(1, A('deaths'));
    const rounds = Math.max(1, A('rounds'));
    const rpd = rounds / deaths;

    const defs = [
      { key: 'AIM', value: clamp((hs / 32) * 55 + (adr / 190) * 45, 0, 100),
        why: `${Math.round(hs)}% headshot · ${Math.round(adr)} ADR`,
        formula: '55% headshot rate + 45% ADR, benchmarked to 32% and 190',
        raw: (g) => per(g).hs },
      { key: 'IMPACT', value: clamp((acs / 280) * 55 + (adr / 200) * 45, 0, 100),
        why: `${Math.round(acs)} ACS · ${Math.round(adr)} ADR`,
        formula: '55% ACS + 45% ADR against a 280 / 200 benchmark',
        raw: (g) => per(g).acs },
      { key: 'DAMAGE', value: clamp(50 + (dd / 45) * 50, 0, 100),
        why: `${dd > 0 ? '+' : ''}${Math.round(dd)} damage delta per round`,
        formula: 'damage dealt minus damage taken, 0 delta = 50',
        raw: (g) => per(g).dd },
      { key: 'ENTRY', value: clamp(50 + ((fb - fd) / Math.max(1, fb + fd)) * 50, 0, 100),
        why: `${fx(fb, 1)} first bloods · ${fx(fd, 1)} first deaths`,
        formula: 'first bloods minus first deaths, balanced at zero',
        raw: (g) => per(g).fb - per(g).fd },
      { key: 'SURVIVAL', value: clamp((rpd / 3.4) * 100, 0, 100),
        why: `${fx(rpd, 2)} rounds per death`,
        formula: 'rounds survived per death against a 3.4 benchmark',
        raw: (g) => per(g).rounds / Math.max(1, per(g).deaths) },
      { key: 'TEAMWORK', value: clamp((trades / deaths / 0.5) * 55 + (assists / rounds / 0.35) * 45, 0, 100),
        why: `${fx(trades, 1)} trades · ${fx(assists / rounds, 2)} assists per round`,
        formula: '55% trade rate + 45% assists per round',
        raw: (g) => per(g).trades + per(g).assists * 0.5 },
      { key: 'UTILITY', value: clamp((plants / 2.2) * 100, 0, 100),
        why: `${fx(plants, 1)} plants + defuses per game`,
        formula: 'plants plus defuses per game against 2.2',
        raw: (g) => per(g).plants + per(g).defuses },
      { key: 'CLUTCH', value: clamp((clutch / 1.6) * 100, 0, 100),
        why: `${fx(clutch, 1)} 1vX rounds won per game`,
        formula: 'clutch rounds won per game against 1.6',
        raw: (g) => per(g).clutch },
      { key: 'ECONOMY', value: clamp((econ / 120) * 100, 0, 100),
        why: `${fx(econ, 1)} damage per 1k spent`,
        formula: 'econ rating against 120 damage per 1,000 credits',
        raw: (g) => per(g).econ }
    ];

    const axes = defs.map((d) => ({ ...d, corr: correlateSkill(games, d.raw) }));
    const ranked = axes.filter((a) => a.corr).sort((a, b) => b.corr.delta - a.corr.delta);
    const wins = games.filter((g) => g.won).length;
    return {
      axes,
      games: games.length,
      source: 'round data',
      top: ranked[0] || null,
      winRate: Math.round((wins / games.length) * 100),
      kast,
      consistency: clamp(100 - (stdDev(games.map((g) => Number(g.acs) || 0)) / Math.max(1, acs)) * 110, 0, 100)
    };
  }

  if (!h.length) return null;
  const avg = (k) => avgOf(h, k);
  const kd = avg('kills') / Math.max(1, avg('deaths'));
  const defs = [
    { key: 'AIM', value: clamp((avg('hs') / 35) * 70 + (kd / 1.8) * 30, 0, 100),
      why: `${Math.round(avg('hs'))}% headshot · ${fx(kd)} K/D`,
      formula: 'headshot rate + K/D from match summaries',
      raw: (g) => Number(g.hs) || 0 },
    { key: 'IMPACT', value: clamp((avg('acs') / 280) * 100, 0, 100),
      why: `${Math.round(avg('acs'))} ACS`,
      formula: 'ACS against a 280 benchmark',
      raw: (g) => Number(g.acs) || 0 },
    { key: 'ENTRY', value: clamp((avg('kills') / Math.max(1, avg('deaths'))) * 55, 0, 100),
      why: `${fx(avg('kills'), 1)} kills · ${fx(avg('deaths'), 1)} deaths`,
      formula: 'kills per death from summaries',
      raw: (g) => Number(g.kills) || 0 },
    { key: 'SURVIVAL', value: clamp(100 - (avg('deaths') - 12) * 5, 0, 100),
      why: `${fx(avg('deaths'), 1)} deaths per game`,
      formula: 'deaths per game, 12 balanced',
      raw: (g) => -(Number(g.deaths) || 0) },
    { key: 'TEAMWORK', value: clamp((avg('assists') / 6) * 100, 0, 100),
      why: `${fx(avg('assists'), 1)} assists per game`,
      formula: 'assists per game against 6',
      raw: (g) => Number(g.assists) || 0 }
  ];
  const fb = h.map((m) => ({ ...m, won: m.result === 'win' }));
  const axes = defs.map((d) => ({ ...d, corr: correlateSkill(fb, d.raw) }));
  const ranked = axes.filter((a) => a.corr).sort((a, b) => b.corr.delta - a.corr.delta);
  return {
    axes,
    games: h.length,
    source: 'match summaries',
    top: ranked[0] || null,
    winRate: pct(h.filter((m) => m.result === 'win').length, h.length),
    kast: 0,
    consistency: clamp(100 - (stdDev(h.map((m) => Number(m.acs) || 0)) / Math.max(1, avg('acs'))) * 110, 0, 100)
  };
}

function renderSkills() {
  const deepReady = (typeof DEEP_INDEX !== 'undefined' && DEEP_INDEX);
  if (!deepReady && typeof ensureDeep === 'function' && !skillsAskedDeep) {
    skillsAskedDeep = true;
    ensureDeep().then(() => { if (state.page === 'skills') renderSkills(); });
  }
  const data = computeSkills();
  const svg = $('radar');
  if (!data) {
    svg.innerHTML = '<text x="190" y="175" text-anchor="middle" fill="#4A5160" font-size="12" font-family="Plus Jakarta Sans" letter-spacing="1.5">NO DATA YET</text>';
    $('skillLegend').innerHTML = '<span style="color:var(--muted);font-size:12px">Play a few games first.</span>';
    if ($('skillSummary')) $('skillSummary').innerHTML = '';
    if ($('skillSub')) $('skillSub').textContent = '';
    return;
  }

  const CX = 190, CY = 172, R = 116;
  const axes = data.axes;
  const n = axes.length;
  const ang = (i) => (-Math.PI / 2) + (i * 2 * Math.PI) / n;

  const rings = [0.25, 0.5, 0.75, 1].map((f) => {
    const pts = axes.map((_, i) => {
      const a = ang(i);
      return `${(CX + Math.cos(a) * R * f).toFixed(1)},${(CY + Math.sin(a) * R * f).toFixed(1)}`;
    }).join(' ');
    return `<polygon points="${pts}" class="radar-grid"/>`;
  }).join('');

  const spokes = axes.map((_, i) => {
    const a = ang(i);
    return `<line x1="${CX}" y1="${CY}" x2="${(CX + Math.cos(a) * R).toFixed(1)}" y2="${(CY + Math.sin(a) * R).toFixed(1)}" class="radar-axis"/>`;
  }).join('');

  const shapePts = axes.map((ax, i) => {
    const a = ang(i);
    const r = (clamp(ax.value, 0, 100) / 100) * R;
    return `${(CX + Math.cos(a) * r).toFixed(1)},${(CY + Math.sin(a) * r).toFixed(1)}`;
  }).join(' ');

  const dots = axes.map((ax, i) => {
    const a = ang(i);
    const r = (clamp(ax.value, 0, 100) / 100) * R;
    return `<circle cx="${(CX + Math.cos(a) * r).toFixed(1)}" cy="${(CY + Math.sin(a) * r).toFixed(1)}" r="3.5" class="radar-dot"/>`;
  }).join('');

  const labels = axes.map((ax, i) => {
    const a = ang(i);
    const lx = CX + Math.cos(a) * (R + 32);
    const ly = CY + Math.sin(a) * (R + 26);
    return `<text x="${lx.toFixed(1)}" y="${ly.toFixed(1)}" text-anchor="middle" class="radar-label">${esc(ax.key)}</text>
      <text x="${lx.toFixed(1)}" y="${(ly + 14).toFixed(1)}" text-anchor="middle" class="radar-val">${Math.round(ax.value)}</text>`;
  }).join('');

  svg.innerHTML = `${rings}${spokes}<polygon points="${shapePts}" class="radar-shape"/>${dots}${labels}`;

  if ($('skillSub')) $('skillSub').textContent = `${data.games} games · ${data.source}`;
  if ($('skillSummary')) {
    const t = data.top;
    $('skillSummary').innerHTML = t
      ? `<span class="ss-kicker">Strongest win signal</span>
         <div class="ss-main"><b>${esc(t.key)}</b> <span>+${t.corr.delta}% win rate</span></div>
         <p>You win <b>${t.corr.hiWr}%</b> of games when ${esc(t.key.toLowerCase())} is above your median, and <b>${t.corr.loWr}%</b> below it.</p>`
      : '<span class="ss-kicker">Correlation</span><p>Play more games with the client open to correlate skills with your results.</p>';
  }

  $('skillLegend').innerHTML = axes.map((ax) => {
    const c = ax.corr;
    return `<div class="skill-card">
      <div class="skill-card-top">
        <b>${esc(ax.key)}</b>
        <span class="skill-val">${Math.round(ax.value)}</span>
      </div>
      <div class="track"><i style="width:${Math.round(ax.value)}%"></i></div>
      <div class="skill-why">${esc(ax.why)}</div>
      <div class="skill-corr ${c && c.delta > 0 ? 'good' : c && c.delta < 0 ? 'bad' : ''}">
        ${c ? `${c.hiWr}% win above median · ${c.loWr}% below <em>${c.delta > 0 ? '+' : ''}${c.delta}%</em>` : '<em>needs more games</em>'}
      </div>
      <div class="skill-formula">${esc(ax.formula)}</div>
    </div>`;
  }).join('');
}

/* ═════════ ANALYTICS ═════════ */function renderAnalytics() {
  const h = history();
  const chrono = h.slice().reverse();

  lineChart($('anAcs'), $('anAcsTip'), chrono.map((m) => ({
    v: m.acs || 0, label: `${m.map} · ${m.acs} ACS`,
    c: m.result === 'win' ? 'var(--success)' : 'var(--accent)'
  })), { id: 'anacs', color: 'var(--ice)' });
  $('anAcsSub').textContent = h.length ? `avg ${Math.round(h.reduce((a, m) => a + (m.acs || 0), 0) / h.length)}` : '';

  lineChart($('anHs'), $('anHsTip'), chrono.map((m) => ({
    v: m.hs || 0, label: `${m.map} · ${m.hs}% HS`, c: 'var(--warning)'
  })), { id: 'anhs', color: 'var(--amber)' });
  $('anHsSub').textContent = h.length ? `avg ${Math.round(h.reduce((a, m) => a + (m.hs || 0), 0) / h.length)}%` : '';

  const recent = h.slice(0, 12).reverse();
  const maxKd = Math.max(2, ...recent.map((m) => (m.kills || 0) / Math.max(1, m.deaths || 1)));
  $('anKd').innerHTML = recent.map((m) => {
    const kd = (m.kills || 0) / Math.max(1, m.deaths || 1);
    return `<div class="metric-row" style="grid-template-columns:70px 1fr 54px">
      <span style="font-size:10.5px;color:var(--muted)">${esc(m.map)}</span>
      <span class="track"><i class="${kd >= 1 ? 'good' : ''}" style="width:${Math.round((kd / maxKd) * 100)}%"></i></span>
      <span class="v">${fx(kd)}</span></div>`;
  }).join('') || '<span style="color:var(--muted);font-size:12px">No data.</span>';

  const agents = Object.entries(aggBy('agent')).sort((a, b) => b[1].games - a[1].games);
  $('anAgents').innerHTML = agents.map(([name, a]) => `
    <div class="metric-row" style="grid-template-columns:96px 1fr 54px">
      <span style="font-size:10.5px;color:var(--muted)">${esc(name)}</span>
      <span class="track"><i class="${a.wr >= 50 ? 'good' : ''}" style="width:${a.wr}%"></i></span>
      <span class="v">${a.wr}%</span></div>`).join('') || '<span style="color:var(--muted);font-size:12px">No data.</span>';

  $('anTableSub').textContent = `${agents.length} agents`;
  $('anTable').innerHTML = agents.map(([name, a]) => {
    const info = agentOf(name);
    return `<div class="row" style="grid-template-columns:1.4fr 60px 70px 60px 60px 60px 60px;cursor:default">
      <span class="cell-agent">${info && info.i ? `<img src="${esc(info.i)}" alt="">` : ''}<span>${esc(name)}</span></span>
      <span class="num mut">${a.games}</span>
      <span class="num ${a.wr >= 50 ? '' : 'mut'}">${a.wr}%</span>
      <span class="num">${fx(a.kd)}</span>
      <span class="num">${a.avgAcs}</span>
      <span class="num mut">${a.avgHs}%</span>
      <span class="num mut">${a.wins}</span>
    </div>`;
  }).join('') || '<div style="padding:16px;color:var(--muted)">No data.</div>';
}

/* ═════════ WEAPONS ═════════ */
let weaponCache = null;
let weaponLoading = false;
let weaponIndex = null;

function weaponLookup(id) {
  if (!id) return null;
  if (!weaponIndex) {
    weaponIndex = {};
    for (const [k, v] of Object.entries(state.assets.weapons || {})) weaponIndex[k.toLowerCase()] = v;
  }
  return weaponIndex[String(id).toLowerCase()] || null;
}

function weaponDistanceIndex() {
  if (typeof DEEP_INDEX === 'undefined' || !DEEP_INDEX || !DEEP_INDEX.list) return {};
  const map = {};
  for (const g of DEEP_INDEX.list) {
    for (const w of (g.weapons || [])) {
      if (!w.id) continue;
      const k = String(w.id).toLowerCase();
      const x = map[k] = map[k] || { kills: 0, dist: 0, n: 0 };
      const n = Math.max(1, w.kills || 1);
      x.kills += w.kills || 0;
      if (w.dist) { x.dist += w.dist * n; x.n += n; }
    }
  }
  for (const k in map) map[k].avg = map[k].n ? map[k].dist / map[k].n : 0;
  return map;
}

function renderWeaponPage() {
  const host = $('weaponStats');
  if (!weaponCache) {
    host.innerHTML = '<div class="stat" style="grid-column:1/-1"><div class="k">Weapons</div><div class="v" style="font-size:16px">Analysing matches…</div><div class="d">Reading round data from your last games</div></div>';
    if (!weaponLoading) loadWeapons();
    return;
  }
  if (!window.__deepAsked && typeof ensureDeep === 'function') {
    window.__deepAsked = true;
    ensureDeep().then(() => { if (state.page === 'weapons') renderWeaponPage(); });
  }
  const w = weaponCache;
  const wdist = weaponDistanceIndex();
  const top = (w.weapons || [])[0];
  const topInfo = top ? weaponLookup(top.id) : null;
  const gunKills = (w.weapons || []).filter((x) => x.id !== 'ability').reduce((a, x) => a + x.kills, 0);
  host.innerHTML = `
    <div class="stat accent"><div class="k">Kills analysed</div><div class="v">${w.total}</div><div class="d">${w.matches} matches</div></div>
    <div class="stat"><div class="k">Top weapon</div><div class="v" style="font-size:18px">${esc(topInfo ? topInfo.n : '—')}</div><div class="d">${top ? top.kills : 0} kills</div></div>
    <div class="stat"><div class="k">Gun kills</div><div class="v">${gunKills}</div><div class="d">excludes abilities</div></div>
    <div class="stat"><div class="k">Ability kills</div><div class="v">${(w.weapons || []).find((x) => x.id === 'ability')?.kills || 0}</div><div class="d">utility damage</div></div>`;

  $('weaponSub').textContent = `${w.weapons.length} weapons · ${w.total} kills`;
  const max = Math.max(1, ...(w.weapons || []).map((x) => x.kills));
  $('weaponList').innerHTML = (w.weapons || []).map((x) => {
    const info = x.id === 'ability' ? null : weaponLookup(x.id);
    const name = x.id === 'ability' ? 'Abilities' : (info ? info.n : 'Unknown');
    const share = Math.round((x.kills / Math.max(1, w.total)) * 100);
    const d = wdist[String(x.id).toLowerCase()];
    const distTxt = d && d.avg ? ` · ${d.avg.toFixed(1)}m avg` : '';
    return `<div class="wrow">
      ${info && info.i ? `<img src="${esc(info.i)}" alt="">` : '<span></span>'}
      <span><div style="font-weight:500">${esc(name)}</div><div style="font-size:10px;color:var(--muted)">${esc(info ? info.cat : 'utility')}${distTxt}</div></span>
      <span class="track"><i style="width:${Math.round((x.kills / max) * 100)}%"></i></span>
      <span class="num">${x.kills}</span>
      <span class="num mut">${share}%</span>
    </div>`;
  }).join('') || '<div style="padding:16px;color:var(--muted)">No kills found.</div>';
}

async function loadWeapons() {
  if (weaponLoading) return;
  weaponLoading = true;
  const btn = $('btnLoadWeapons');
  btn.disabled = true;
  btn.textContent = 'Analysing…';
  $('weaponList').innerHTML = '<div style="padding:18px;color:var(--muted);font-size:12px">Reading match details…</div>';
  try {
    weaponCache = await bridge.getWeaponStats(10);
    renderWeaponPage();
    toast('Weapon data loaded.', true);
  } catch (e) {
    $('weaponList').innerHTML = `<div style="padding:18px;color:var(--muted);font-size:12px">Could not analyse: ${esc(e.message || e)}</div>`;
    toast('Weapon analysis failed.');
  } finally {
    weaponLoading = false;
    btn.disabled = false;
    btn.textContent = 'Analyse matches';
  }
}
document.addEventListener('click', (e) => {
  if (e.target && e.target.id === 'btnLoadWeapons') loadWeapons();
});

/* ═════════ COMPARE ═════════ */
function renderCompare() {
  const agg = aggBy('agent');
  const names = Object.keys(agg).sort();
  const selA = $('cmpA');
  const selB = $('cmpB');
  if (!names.length) {
    $('cmpBody').innerHTML = '<div style="padding:16px;color:var(--muted)">No agent data yet.</div>';
    return;
  }
  if (!selA.options.length) {
    selA.innerHTML = names.map((n) => `<option value="${esc(n)}">${esc(n)}</option>`).join('');
    selB.innerHTML = selA.innerHTML;
    selB.selectedIndex = Math.min(1, names.length - 1);
  }
  const a = agg[selA.value] || agg[names[0]];
  const b = agg[selB.value] || agg[names[Math.min(1, names.length - 1)]];
  const aName = selA.value || names[0];
  const bName = selB.value || names[Math.min(1, names.length - 1)];
  const ai = agentOf(aName), bi = agentOf(bName);

  const rows = [
    ['Games', a.games, b.games, 0],
    ['Win rate', `${a.wr}%`, `${b.wr}%`, a.wr - b.wr],
    ['K/D', fx(a.kd), fx(b.kd), Number((a.kd - b.kd).toFixed(2))],
    ['ACS', a.avgAcs, b.avgAcs, a.avgAcs - b.avgAcs],
    ['Headshot', `${a.avgHs}%`, `${b.avgHs}%`, a.avgHs - b.avgHs],
    ['Kills', a.kills, b.kills, a.kills - b.kills],
    ['Deaths', a.deaths, b.deaths, a.deaths - b.deaths],
    ['Assists', a.assists, b.assists, a.assists - b.assists]
  ];

  $('cmpBody').innerHTML = `
    <div class="grid g-2" style="margin-bottom:16px">
      <div class="cmp-agent">${ai && ai.i ? `<img src="${esc(ai.i)}" alt="">` : ''}<div><b>${esc(aName)}</b><span>${esc(ai ? ai.r : '')} · ${plural(a.games, 'game')}</span></div></div>
      <div class="cmp-agent">${bi && bi.i ? `<img src="${esc(bi.i)}" alt="">` : ''}<div><b>${esc(bName)}</b><span>${esc(bi ? bi.r : '')} · ${plural(b.games, 'game')}</span></div></div>
    </div>
    <div class="cmp-head"><span>Metric</span><span style="text-align:right">${esc(aName)}</span><span style="text-align:right">${esc(bName)}</span><span style="text-align:right">Delta</span></div>
    ${rows.map(([label, av, bv, d]) => {
      const cls = d > 0 ? 'up' : d < 0 ? 'down' : '';
      const dtxt = d === 0 ? '—' : `${d > 0 ? '+' : ''}${d}`;
      return `<div class="cmp-row"><span class="lab">${esc(label)}</span>
        <span class="a">${esc(av)}</span><span class="b">${esc(bv)}</span>
        <span class="d ${cls}">${esc(dtxt)}</span></div>`;
    }).join('')}`;
}

/* ═════════ GOALS ═════════ */
function renderGoals() {
  const h = history();
  if (!h.length) {
    $('goalList').innerHTML = '<span style="color:var(--muted);font-size:12px">No games tracked yet.</span>';
    $('goalNext').textContent = 'Play a game to start tracking goals.';
    return;
  }
  const games = h.length;
  const wins = h.filter((m) => m.result === 'win').length;
  const winRate = pct(wins, games);
  const hsAvg = h.reduce((a, m) => a + (m.hs || 0), 0) / games;
  const acsAvg = h.reduce((a, m) => a + (m.acs || 0), 0) / games;
  const kd = h.reduce((a, m) => a + (m.kills || 0), 0) / Math.max(1, h.reduce((a, m) => a + (m.deaths || 0), 0));
  const streak = longestStreak(h);
  const rrGain = h.reduce((a, m) => a + (m.rrChange || 0), 0);

  const goals = [
    { name: 'Win 3 games in a row', have: streak, need: 3, unit: '', hint: `Best streak so far: ${streak}` },
    { name: 'Hold a 25% headshot rate', have: Math.round(hsAvg), need: 25, unit: '%', hint: `Currently ${Math.round(hsAvg)}%` },
    { name: 'Reach a 1.00 K/D', have: Number(fx(kd)), need: 1, unit: '', hint: `Currently ${fx(kd)}` },
    { name: 'Average 200 ACS', have: Math.round(acsAvg), need: 200, unit: '', hint: `Currently ${Math.round(acsAvg)}` },
    { name: 'Play 20 tracked games', have: games, need: 20, unit: '', hint: `${games} games synced` },
    { name: 'Finish with positive RR', have: rrGain, need: 1, unit: '', hint: `${rrGain > 0 ? '+' : ''}${rrGain} RR across tracked games` }
  ];

  const done = goals.filter((g) => g.have >= g.need).length;
  $('goalCount').textContent = `${done}/${goals.length}`;

  $('goalList').innerHTML = goals.map((g) => {
    const p = clamp((g.have / g.need) * 100, 0, 100);
    const complete = g.have >= g.need;
    return `<div class="goal-row">
      <span class="tick ${complete ? 'done' : ''}">${complete ? '✓' : ''}</span>
      <div>
        <div class="nm">${esc(g.name)}</div>
        <div class="hint">${esc(g.hint)}</div>
        <div class="bar"><i style="width:${p}%;background:${complete ? 'var(--success)' : 'var(--accent)'}"></i></div>
      </div>
      <span style="font-family:var(--display);font-size:12px;color:${complete ? 'var(--success)' : 'var(--text-2)'};text-align:right">
        ${esc(String(g.have))}${esc(g.unit)} / ${esc(String(g.need))}${esc(g.unit)}
      </span>
    </div>`;
  }).join('');

  const next = goals.filter((g) => g.have < g.need).sort((x, y) => (y.have / y.need) - (x.have / x.need))[0];
  $('goalNext').innerHTML = next
    ? `Closest goal: <b style="color:var(--text)">${esc(next.name)}</b> — you are at <b style="color:var(--text)">${esc(String(next.have))}${esc(next.unit)}</b> of ${esc(String(next.need))}${esc(next.unit)}.<br>
       At your current ${winRate}% win rate, this is the most reachable next target.`
    : 'All current goals are complete. Raise the bar on the Performance page.';
}

/* ═════════ ACCOUNTS + INVITE ═════════ */
function inviteCode() {
  const p = state.profile || {};
  const seed = `${p.name || 'player'}${p.tag || ''}`.toLowerCase();
  let hash = 0;
  for (let i = 0; i < seed.length; i++) hash = (hash * 31 + seed.charCodeAt(i)) >>> 0;
  return `SPC${hash.toString(36).toUpperCase().slice(0, 5).padStart(5, 'X')}`;
}

let discordBusy = false;

function renderAccounts() {
  const s = state.settings || {};
  const profile = s.discordProfile && s.discordProfile.id ? s.discordProfile : null;
  const legacyTag = !profile && s.discordTag ? s.discordTag : '';
  const discord = profile ? (profile.displayName || profile.globalName || profile.username || 'Discord') : legacyTag;
  const riot = s.riotLinked ? (state.profile ? `${state.profile.name}#${state.profile.tag}` : 'Linked') : '';
  $('linkSub').textContent = profile && riot ? 'Both linked' : profile || riot ? 'Partially linked' : 'Not linked';

  let discordSub = 'Connect with Discord — opens Discord in your browser';
  if (profile) {
    const handle = profile.username ? `@${profile.username}` : '';
    const server = profile.inGuild
      ? (profile.tier1 ? 'Nyllism server · Tier 1' : 'Nyllism server')
      : 'Not in the Nyllism server';
    discordSub = `${handle ? handle + ' · ' : ''}${server}`;
  } else if (legacyTag) {
    discordSub = 'Saved name (not verified) — reconnect to verify';
  } else if (discordBusy) {
    discordSub = 'Waiting for approval in your browser…';
  }

  $('linksBody').innerHTML = `
    <div class="link-card${profile ? ' is-linked' : ''}">
      ${profile && profile.avatar ? `<img class="ico discord-avatar" src="${esc(profile.avatar)}" alt="">` : '<span class="ico discord">D</span>'}
      <div class="info">
        <b>${discord ? esc(discord) : 'Discord'}${profile ? ' <i class="link-check">Connected</i>' : ''}</b>
        <span>${esc(discordSub)}</span>
      </div>
      ${profile
        ? '<button class="btn sm" id="btnDiscord">Disconnect</button>'
        : `<button class="btn sm${discordBusy ? ' busy' : ''}" id="btnDiscord"${discordBusy ? ' disabled' : ''}>${discordBusy ? 'Waiting…' : 'Connect'}</button>`}
    </div>
    <div class="link-card">
      <span class="ico riot">R</span>
      <div class="info">
        <b>${riot ? esc(riot) : 'Riot account'}</b>
        <span>${riot ? 'Detected from your Valorant client' : 'Detect from the running client'}</span>
      </div>
      <button class="btn sm" id="btnRiot">${riot ? 'Re-detect' : 'Detect'}</button>
    </div>
    <p style="font-size:10.5px;color:var(--muted);line-height:1.6">
      Discord Connect opens Discord's official sign-in in your browser and verifies your account through the Nyllism app.
      SPECTRE stores only your Discord name, avatar and server roles — never your password or token.
      Riot linking reads the account already signed in to the game on this PC.
    </p>`;

  $('btnDiscord').addEventListener('click', connectDiscord);
  $('btnRiot').addEventListener('click', connectRiot);
}

async function connectDiscord() {
  if (discordBusy) return;
  const profile = state.settings && state.settings.discordProfile;
  if (profile && profile.id) {
    await saveSettings({ discordProfile: null, discordTag: '' });
    renderAccounts();
    toast('Discord disconnected.', true);
    return;
  }
  if (!bridge.discordConnect) { toast('Discord connect is unavailable in this build.'); return; }
  discordBusy = true;
  renderAccounts();
  toast('Opening Discord in your browser — approve the request to connect.');
  try {
    const next = await bridge.discordConnect();
    discordBusy = false;
    if (!next || !next.id) throw new Error('Discord did not return a profile.');
    await saveSettings({ discordProfile: next, discordTag: next.username || '' });
    renderAccounts();
    const where = next.inGuild ? (next.tier1 ? ' · Nyllism server · Tier 1' : ' · Nyllism server') : '';
    toast(`Discord connected: ${next.displayName || next.username}${where}`, true);
  } catch (err) {
    discordBusy = false;
    renderAccounts();
    const msg = typeof err === 'string' ? err : (err && err.message) || 'Discord connection failed.';
    toast(msg, false);
  }
}

async function connectRiot() {
  const p = state.profile;
  if (!p || !p.name) { toast('Open Valorant first so the client can be read.'); return; }
  await saveSettings({ riotLinked: true, riotId: `${p.name}#${p.tag}` });
  renderAccounts();
  toast(`Riot account linked: ${p.name}#${p.tag}`, true);
}

function renderInvite() {
  const code = inviteCode();
  const p = state.profile || {};
  const link = `${NYLLISM_BASE}/?invite=${code}`;
  $('inviteBody').innerHTML = `
    <div style="display:flex;align-items:center;justify-content:space-between;gap:12px;padding:14px;background:var(--bg-2);border:1px solid var(--line);border-radius:8px">
      <div>
        <div style="font-size:10px;letter-spacing:.16em;text-transform:uppercase;color:var(--muted)">Your invite code</div>
        <div class="invite-code">${esc(code)}</div>
      </div>
      <button class="btn sm" id="btnCopyCode">Copy</button>
    </div>
    <div style="display:flex;gap:8px;flex-wrap:wrap">
      <button class="btn sm" id="btnCopyLink">Copy invite link</button>
      <button class="btn sm" id="btnOpenInvite">Open in browser</button>
    </div>
    <p style="font-size:10.5px;color:var(--muted);line-height:1.6">
      Friends open the link, sign in through Nyllism, and add
      <b>${esc(p.name ? `${p.name}#${p.tag}` : 'your Riot ID')}</b>.
    </p>`;

  const copy = async (text, label) => {
    const ok = typeof copyText === 'function' ? await copyText(text) : false;
    if (ok) toast(`${label} copied.`, true);
    else toast(`${label}: ${text}`);
  };
  $('btnCopyCode').addEventListener('click', () => copy(code, 'Invite code'));
  $('btnCopyLink').addEventListener('click', () => copy(link, 'Invite link'));
  $('btnOpenInvite').addEventListener('click', () => bridge.openExternal(link).catch(() => {}));
}

/* ═════════ wiring ═════════ */
(function wireExtra() {
  ['cmpA', 'cmpB'].forEach((id) => {
    const el = $(id);
    if (el) el.addEventListener('change', renderCompare);
  });
})();
