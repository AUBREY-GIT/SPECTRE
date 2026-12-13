'use strict';
/* ═══════════════════════════════════════════════════════════════════════
   MATCH REPORT v2
   Tabs: Overview · Rounds · Economy · Duels · Advanced
   All numbers come from the Rust stat engine (real round data).
   ═══════════════════════════════════════════════════════════════════════ */

let REPORT = null;
let baselineCache = null;
let baselinePromise = null;

async function getBaselines() {
  if (baselineCache) return baselineCache;
  if (baselinePromise) return baselinePromise;
  baselinePromise = bridge
    .getBaselines(10)
    .then((b) => { baselineCache = b; return b; })
    .catch(() => null)
    .finally(() => { baselinePromise = null; });
  return baselinePromise;
}

const NUM_KEYS = ['acs', 'adr', 'dd', 'kast', 'kd', 'hs', 'fb', 'fd', 'trades', 'clutch',
  'plants', 'defuses', 'econ', 'impact', 'rating', 'kills', 'deaths', 'assists', 'score', 'dmg', 'taken'];

function averageGames(games) {
  if (!games || !games.length) return null;
  const out = { games: games.length, wins: games.filter((g) => g.won).length };
  for (const k of NUM_KEYS) {
    out[k] = games.reduce((a, g) => a + (Number(g[k]) || 0), 0) / games.length;
  }
  return out;
}

function baseSummary(base) {
  if (!base || !base.games) return null;
  if (base._s) return base._s;
  const avg = averageGames(base.games);
  const best = {};
  for (const k of ['kills', 'acs', 'adr', 'kast', 'hs', 'clutch', 'impact', 'rating']) {
    let top = null;
    for (const g of base.games) {
      if (!top || (Number(g[k]) || 0) > (Number(top[k]) || 0)) top = g;
    }
    best[k] = top;
  }
  base._s = { avg, best, count: base.matches };
  return base._s;
}

function gradeOf(value, base) {
  if (!base || !Number.isFinite(base) || base <= 0) return { g: '–', cls: 'c' };
  const r = value / base;
  if (r >= 1.22) return { g: 'S', cls: 's' };
  if (r >= 1.06) return { g: 'A', cls: 'a' };
  if (r >= 0.94) return { g: 'B', cls: 'b' };
  if (r >= 0.78) return { g: 'C', cls: 'c' };
  return { g: 'D', cls: 'd' };
}

const END_LABEL = {
  Eliminated: 'Elimination',
  'Bomb defused': 'Defused',
  'Bomb detonated': 'Detonated',
  'Round timer expired': 'Time out',
};
const BUY_LABEL = { pistol: 'Pistol', full: 'Full buy', force: 'Force', eco: 'Eco' };

function roundName(end) {
  return END_LABEL[end] || end || '—';
}

function weaponName(id, dtype) {
  if (!id || id === '00000000-0000-0000-0000-000000000000') {
    return dtype && dtype !== 'Weapon' ? 'Ability' : 'Unknown';
  }
  const w = typeof weaponLookup === 'function' ? weaponLookup(id) : null;
  return w ? w.n : 'Unknown';
}

function weaponIcon(id) {
  const w = id && typeof weaponLookup === 'function' ? weaponLookup(id) : null;
  return w ? w.i : '';
}

/* ── entry point ───────────────────────────── */
async function openMatchDetail(id) {
  if (!id) return;
  if (String(id).startsWith('manual-')) {
    toast('Manual entries have no scoreboard.');
    return;
  }
  openDetail('<div class="rep-loading">Reading match report…</div>');
  try {
    const [s, base] = await Promise.all([
      bridge.getMatchSummary(id),
      getBaselines(),
    ]);
    if (!s) {
      openDetail('<div class="rep-loading">Match data unavailable.</div>');
      return;
    }
    REPORT = { s, base, tab: 'overview', openRound: null };
    drawReport();
  } catch (e) {
    openDetail(`<div class="rep-loading">Could not load match: ${esc(e.message || e)}</div>`);
  }
}

function reportCtx() {
  const s = REPORT.s;
  const deep = s.deep || {};
  const P = deep.p || {};
  const players = s.players || [];
  const byPuuid = {};
  for (const p of players) byPuuid[p.puuid] = p;
  const mine = players.filter((p) => p.team === s.myTeam);
  const theirs = players.filter((p) => p.team !== s.myTeam);
  const mePu = deep.me || (state.profile && state.profile.puuid);
  const me = mine.find((p) => p.puuid === mePu) || mine[0] || {};
  return {
    s,
    P,
    players,
    byPuuid,
    mine,
    theirs,
    me,
    m: P[me.puuid] || {},
    rounds: deep.rounds || [],
    duels: deep.duels || [],
  };
}

function drawReport() {
  if (!REPORT) return;
  const c = reportCtx();
  const body = $('detailBody');
  body.innerHTML = `
    ${headHTML(c)}
    <div class="rep-tabs seg">
      ${tabBtn('overview', 'Overview')}
      ${tabBtn('rounds', 'Round by round')}
      ${tabBtn('economy', 'Economy')}
      ${tabBtn('duels', 'Duels')}
      ${tabBtn('advanced', 'Advanced')}
    </div>
    <div id="repPane">${paneHTML(c)}</div>
  `;
  body.querySelectorAll('[data-tab]').forEach((b) =>
    b.addEventListener('click', () => {
      REPORT.tab = b.dataset.tab;
      drawReport();
    }));
  body.querySelectorAll('[data-round]').forEach((r) =>
    r.addEventListener('click', () => {
      const n = Number(r.dataset.round);
      REPORT.openRound = REPORT.openRound === n ? null : n;
      drawReport();
    }));
}

function tabBtn(id, label) {
  return `<button class="${REPORT.tab === id ? 'active' : ''}" data-tab="${id}">${label}</button>`;
}

function paneHTML(c) {
  switch (REPORT.tab) {
    case 'rounds': return roundsHTML(c);
    case 'economy': return economyHTML(c);
    case 'duels': return duelsHTML(c);
    case 'advanced': return advancedHTML(c);
    default: return overviewHTML(c);
  }
}

/* ── header ────────────────────────────────── */
function headHTML(c) {
  const { s, m } = c;
  const when = s.start
    ? new Date(s.start).toLocaleString(undefined, {
      month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit',
    })
    : '';
  const badges = badgeList(c);
  return `
    <div class="rep-head">
      <div>
        <div class="rep-eyebrow">
          <span class="badge ${s.won ? 'win' : 'loss'}">${s.won ? 'Victory' : 'Defeat'}</span>
          <span class="badge">${esc((s.mode || '').toUpperCase())}</span>
          ${s.duration ? `<span class="rep-meta">${s.duration} min</span>` : ''}
          ${when ? `<span class="rep-meta">${esc(when)}</span>` : ''}
        </div>
        <h1 class="rep-title">${esc(s.map)}</h1>
        ${badges.length ? `<div class="rep-badges">${badges.map(badgeHTML).join('')}</div>` : ''}
      </div>
      <div class="rep-score">
        <span class="${s.won ? 'win' : 'loss'}">${s.roundsWon}</span>
        <span class="dash">—</span>
        <span class="${s.won ? 'loss' : 'win'}">${s.roundsLost}</span>
      </div>
    </div>
  `;
}

function badgeList(c) {
  const m = c.m || {};
  const out = [];
  const add = (label, cls) => out.push({ label, cls });
  if (m.ace) add(`${m.ace} ace${m.ace > 1 ? 's' : ''}`, 'gold');
  if (m.clutch) add(`${m.clutch} 1vX clutch win${m.clutch > 1 ? 's' : ''}`, 'good');
  if (m.fb >= 3) add(`${m.fb} first bloods`, 'blue');
  if ((m.mk && m.mk[5]) || (m.mk && m.mk[4])) {
    const n = (m.mk[5] || 0) + (m.mk[4] || 0);
    if (n) add(`${n}× 4K+`, 'gold');
  }
  if (m.kast >= 80) add('KAST 80%+', 'good');
  if (m.flawless) add(`${m.flawless} flawless round${m.flawless > 1 ? 's' : ''}`, 'good');
  if (m.plants >= 3) add(`${m.plants} plants`, 'blue');
  if (m.defuses) add(`${m.defuses} defuse${m.defuses > 1 ? 's' : ''}`, 'blue');
  if (m.impact >= 360) add('High impact', 'accent');
  return out.slice(0, 6);
}

function badgeHTML(b) {
  return `<span class="rep-badge ${b.cls}">${esc(b.label)}</span>`;
}

/* ── overview ──────────────────────────────── */
function overviewHTML(c) {
  const { s, m } = c;
  const base = baseSummary(REPORT.base);
  return `
    <div class="grid g-3 rep-stats">
      ${statCard('Impact', m.impact ?? '—', 'our formula · 0–500', 'accent')}
      ${scoreCardHTML(m.rating)}
      ${statCard('ACS', m.acs ?? '—', `${m.kills || 0} / ${m.deaths || 0} / ${m.assists || 0}`)}
      ${statCard('KAST', m.kast != null ? `${m.kast}%` : '—', `${m.kast || 0} of ${s.deep?.played || c.rounds.length} rounds`)}
      ${statCard('ADR', m.adr ?? '—', `DDΔ ${signed(m.dd)} / round`)}
      ${statCard('Headshot', m.hs != null ? `${m.hs}%` : '—', `${m.fb || 0} first bloods · ${m.fd || 0} first deaths`)}
    </div>

    ${vsPanel(c, base)}

    <div class="card" style="margin-top:16px">
      <div class="card-head"><h2>Round timeline</h2><span class="sub">${c.rounds.length} rounds</span></div>
      ${stripHTML(c)}
      <div class="rep-legend">
        <span><i class="lg w"></i>Won</span>
        <span><i class="lg l"></i>Lost</span>
        <span class="rep-legend-note">Hover a round for result · site</span>
      </div>
    </div>

    ${scoreboardHTML(c, 'Your team', c.mine, s.roundsWon)}
    ${scoreboardHTML(c, 'Opponents', c.theirs, s.roundsLost)}
    <p class="rep-note">Impact and SPECTRE rating are calculated by SPECTRE from your round data. They are not Riot's Performance Score and not Tracker.gg's Tracker Score.</p>
  `;
}

function statCard(k, v, d, cls) {
  return `<div class="stat ${cls || ''}"><div class="k">${esc(k)}</div><div class="v">${esc(v)}</div><div class="d">${esc(d)}</div></div>`;
}

function scoreCardHTML(rating) {
  const v = Number(rating) || 0;
  const g = typeof scoreGrade === 'function' ? scoreGrade(v) : { l: '—', c: 'c' };
  return `<div class="stat"><div class="k">SPECTRE score</div>
    <div class="v" style="display:flex;align-items:center;gap:8px">${v || '—'}${v ? `<i class="grade g-${g.c}">${g.l}</i>` : ''}</div>
    <div class="d">our formula · 0–1000</div></div>`;
}

function signed(n) {
  if (n == null || n === '—') return '—';
  const v = Number(n);
  if (!Number.isFinite(v)) return '—';
  return `${v > 0 ? '+' : ''}${v}`;
}

function stripHTML(c) {
  if (!c.rounds.length) return '<div class="rep-empty">No round data.</div>';
  return `<div class="round-strip">${c.rounds.map((r) => {
    const mine = r.w === c.s.myTeam;
    return `<div class="round ${r.w ? (mine ? 'w' : 'l') : ''}"
      data-r="R${r.n} · ${esc(r.w || '?')} · ${esc(roundName(r.end))}${r.site ? ` · ${esc(r.site)}` : ''}"></div>`;
  }).join('')}</div>`;
}

/* ── vs your last 10 ───────────────────────── */
function vsPanel(c, base) {
  if (!base) {
    return `<div class="card rep-vs"><div class="card-head"><h2>Compared to your last 10</h2><span class="sub">baseline unavailable</span></div>
      <div class="rep-empty">Start Valorant and reload a match to build a rolling baseline.</div></div>`;
  }
  const a = base.avg;
  const m = c.m;
  const rows = [
    ['ACS', m.acs, a.acs, 0],
    ['KAST', m.kast, a.kast, 0, '%'],
    ['ADR', m.adr, a.adr, 0],
    ['Damage Δ', m.dd, a.dd, 0],
    ['Headshot', m.hs, a.hs, 0, '%'],
    ['K/D', m.kd, a.kd, 2],
    ['First bloods', m.fb, a.fb, 1],
    ['Econ rating', m.econ, a.econ, 1],
  ];
  const cells = rows.map(([label, val, avg, dp, suf]) => {
    const v = Number(val) || 0;
    const av = Number(avg) || 0;
    const ev = gradeOf(v, av);
    const delta = v - av;
    const dp2 = suf === '%' ? 0 : dp;
    return `<div class="vs-row">
      <span class="vs-l">${label}</span>
      <span class="vs-v">${fmt(v, dp2)}${suf || ''}</span>
      <span class="vs-avg">${fmt(av, dp2)}${suf || ''}</span>
      <span class="vs-d ${delta >= 0 ? 'up' : 'down'}">${delta >= 0 ? '+' : ''}${fmt(delta, dp2)}</span>
      <span class="grade g-${ev.cls}">${ev.g}</span>
    </div>`;
  }).join('');
  return `<div class="card rep-vs">
    <div class="card-head"><h2>Compared to your last ${base.count}</h2><span class="sub">${base.avg.wins}W · ${base.count - base.avg.wins}L</span></div>
    <div class="vs-head"><span></span><span>This game</span><span>Average</span><span>Δ</span><span>Grade</span></div>
    ${cells}
  </div>`;
}

function fmt(n, dp) {
  if (n == null || !Number.isFinite(Number(n))) return '—';
  return dp === 0 ? String(Math.round(Number(n))) : Number(n).toFixed(dp);
}

/* ── scoreboard ────────────────────────────── */
function scoreboardHTML(c, label, list, wonRounds) {
  if (!list.length) return '';
  const mvp = list.slice().sort((a, b) => (b.acs || 0) - (a.acs || 0))[0] || {};
  const maxAcs = Math.max(1, ...list.map((p) => p.acs || 0));
  const avg = (k) => {
    const vals = list.map((p) => (c.P[p.puuid] || {})[k]).filter((v) => typeof v === 'number');
    return vals.length ? Math.round(vals.reduce((a, b) => a + b, 0) / vals.length) : 0;
  };
  const rows = list.map((p) => {
    const d = c.P[p.puuid] || {};
    const t = tierOf(p.tier);
    const isMvp = p.puuid === mvp.puuid;
    return `<div class="sb-row ${isMvp ? 'mvp' : ''}">
      <div class="sb-p">
        ${p.agentIcon ? `<img src="${esc(p.agentIcon)}" alt="">` : '<span class="sb-noimg"></span>'}
        <div class="sb-pn">
          <b>${esc(p.name || 'Unknown')}${isMvp ? '<i class="mvp-tag">MVP</i>' : ''}</b>
          <span>#${esc(p.tag || '')} · ${esc(p.agent || '')}</span>
        </div>
      </div>
      <div class="sb-rk">${t.small ? `<img src="${esc(t.small)}" alt="">` : ''}</div>
      <div class="sb-kda"><b>${p.kills || 0}</b><span>/</span>${p.deaths || 0}<span>/</span>${p.assists || 0}</div>
      <div class="sb-acs">
        <span>${p.acs ?? '—'}</span>
        <i class="sb-bar"><i style="width:${Math.round(((p.acs || 0) / maxAcs) * 100)}%"></i></i>
      </div>
      <div class="sb-n">${d.kast != null ? d.kast + '%' : '—'}</div>
      <div class="sb-n">${d.adr ?? '—'}</div>
      <div class="sb-n">${p.hs ?? 0}%</div>
      <div class="sb-n">${d.fb ?? 0}</div>
      <div class="sb-n ${d.dd > 0 ? 'up' : d.dd < 0 ? 'down' : ''}">${signed(d.dd)}</div>
    </div>`;
  }).join('');
  return `<div class="card rep-sb">
    <div class="card-head">
      <h2>${label}</h2>
      <span class="sub">${wonRounds} rounds · ${avg('acs')} avg ACS · ${avg('kast')}% KAST</span>
    </div>
    <div class="sb-head">
      <span>Player</span><span>Rank</span><span>K / D / A</span><span>ACS</span>
      <span>KAST</span><span>ADR</span><span>HS</span><span>FB</span><span>DDΔ</span>
    </div>
    ${rows}
  </div>`;
}

/* ── rounds tab ────────────────────────────── */
function roundsHTML(c) {
  if (!c.rounds.length) return '<div class="rep-empty">No round data.</div>';
  const rows = c.rounds.map((r) => {
    const mine = r.w === c.s.myTeam;
    const open = REPORT.openRound === r.n;
    const mySide = r.role
      ? (mine ? r.role : (r.role === 'attack' ? 'defense' : 'attack'))
      : '';
    const sideTag = mySide === 'attack' ? 'ATK' : mySide === 'defense' ? 'DEF' : '';
    return `<div class="rnd-wrap">
      <button class="rnd-row ${mine ? 'w' : 'l'}" data-round="${r.n}">
        <span class="rnd-n">R${r.n}${sideTag ? `<em>${sideTag}</em>` : ''}</span>
        <span class="rnd-res ${mine ? 'w' : 'l'}">${mine ? 'WIN' : 'LOSS'}</span>
        <span class="rnd-end">${esc(roundName(r.end))}</span>
        <span class="rnd-site">${r.site ? `Site ${esc(r.site)}` : '—'}</span>
        <span class="rnd-buy">
          <i class="buy ${r.buy?.[c.s.myTeam] || ''}">${BUY_LABEL[r.buy?.[c.s.myTeam]] || '—'}</i>
          <i class="buy vs">vs</i>
          <i class="buy ${r.buy?.[c.s.myTeam === 'Blue' ? 'Red' : 'Blue'] || ''}">${BUY_LABEL[r.buy?.[c.s.myTeam === 'Blue' ? 'Red' : 'Blue']] || '—'}</i>
        </span>
        <span class="rnd-kills">${(r.kills || []).length} kills</span>
        <span class="rnd-chev ${open ? 'open' : ''}">›</span>
      </button>
      ${open ? killFeedHTML(c, r) : ''}
    </div>`;
  }).join('');
  return `<div class="card"><div class="card-head"><h2>Round by round</h2>
    <span class="sub">Click a round for the kill feed</span></div>${rows}</div>`;
}

function killFeedHTML(c, r) {
  const kills = r.kills || [];
  if (!kills.length) {
    return `<div class="kf"><div class="kf-empty">No kills recorded in this round.</div></div>`;
  }
  const lines = kills.map((k) => {
    const kp = c.byPuuid[k.k] || {};
    const vp = c.byPuuid[k.v] || {};
    const kMine = kp.team === c.s.myTeam;
    const icon = weaponIcon(k.w);
    return `<div class="kf-line">
      <span class="kf-t">${(k.t || 0).toFixed(1)}s</span>
      <span class="kf-p ${kMine ? 'mine' : 'theirs'}">${esc(kp.name || '?')}</span>
      <span class="kf-arrow">→</span>
      <span class="kf-p ${kMine ? 'theirs' : 'mine'}">${esc(vp.name || '?')}</span>
      <span class="kf-w">${icon ? `<img src="${esc(icon)}" alt="">` : ''}${esc(weaponName(k.w, k.dt))}</span>
      ${k.d ? `<span class="kf-d">${k.d}m</span>` : ''}
      ${k.a && k.a.length ? `<span class="kf-a">+${k.a.length}</span>` : ''}
    </div>`;
  }).join('');
  return `<div class="kf">${lines}</div>`;
}

/* ── economy tab ───────────────────────────── */
function economyHTML(c) {
  const s = c.s;
  const myBuy = {};
  for (const r of c.rounds) {
    const kind = r.buy?.[s.myTeam] || 'eco';
    myBuy[kind] = myBuy[kind] || { rounds: 0, wins: 0 };
    myBuy[kind].rounds += 1;
    if (r.w === s.myTeam) myBuy[kind].wins += 1;
  }
  const buyRows = ['pistol', 'full', 'force', 'eco']
    .filter((k) => myBuy[k])
    .map((k) => {
      const b = myBuy[k];
      const wr = Math.round((b.wins / b.rounds) * 100);
      return `<div class="buy-row">
        <span class="buy-name"><i class="buy ${k}">${BUY_LABEL[k]}</i></span>
        <span class="buy-rounds">${plural(b.rounds, 'round')}</span>
        <span class="buy-wr">${wr}% won</span>
        <i class="sb-bar"><i style="width:${wr}%"></i></i>
      </div>`;
    }).join('');

  const maxSpend = Math.max(1, ...c.rounds.flatMap((r) => [
    r.spent?.[s.myTeam] || 0,
    r.spent?.[s.myTeam === 'Blue' ? 'Red' : 'Blue'] || 0,
  ]));
  const spendRows = c.rounds.map((r) => {
    const mine = (r.spent?.[s.myTeam] || 0);
    const theirs = (r.spent?.[s.myTeam === 'Blue' ? 'Red' : 'Blue'] || 0);
    return `<div class="spend-row">
      <span class="spend-n">R${r.n}</span>
      <i class="spend-bar mine"><i style="width:${Math.round((mine / maxSpend) * 100)}%"></i></i>
      <span class="spend-v">${credits(mine)}</span>
      <i class="spend-bar them"><i style="width:${Math.round((theirs / maxSpend) * 100)}%"></i></i>
      <span class="spend-v">${credits(theirs)}</span>
    </div>`;
  }).join('');

  const econRows = [...c.mine, ...c.theirs].map((p) => {
    const d = c.P[p.puuid] || {};
    const mine = p.team === s.myTeam;
    return `<div class="econ-row ${mine ? '' : 'them'}">
      <span class="econ-p">${esc(p.name || '?')}</span>
      <span class="econ-n">${credits(d.spent)}</span>
      <span class="econ-n">${fmt(d.econ, 1)}</span>
      <span class="econ-n">${d.plants || 0}</span>
      <span class="econ-n">${d.defuses || 0}</span>
    </div>`;
  }).join('');

  return `
    ${sideCard(c)}
    <div class="grid g-2">
      <div class="card">
        <div class="card-head"><h2>Your buy win rate</h2><span class="sub">by round type</span></div>
        ${buyRows || '<div class="rep-empty">No economy data.</div>'}
      </div>
      <div class="card">
        <div class="card-head"><h2>Credits spent</h2><span class="sub">your team vs opponents</span></div>
        <div class="spend-legend"><span><i class="lg mine"></i>You</span><span><i class="lg them"></i>Opponents</span></div>
        ${spendRows || '<div class="rep-empty">No spend data.</div>'}
      </div>
    </div>
    <div class="card" style="margin-top:16px">
      <div class="card-head"><h2>Economy rating</h2><span class="sub">damage per 1,000 credits spent</span></div>
      <div class="econ-head"><span>Player</span><span>Spent</span><span>Econ</span><span>Plants</span><span>Defuses</span></div>
      ${econRows}
    </div>`;
}

function credits(n) {
  const v = Number(n) || 0;
  return v >= 1000 ? `${(v / 1000).toFixed(1)}k` : String(v);
}

function sideCard(c) {
  const s = c.s;
  const roles = (s.deep && s.deep.roles) || {};
  const r = roles[s.myTeam] || {};
  if (!r.atkPlayed && !r.defPlayed) return '';
  const atkWr = r.atkPlayed ? Math.round((r.atkWon / r.atkPlayed) * 100) : 0;
  const defWr = r.defPlayed ? Math.round((r.defWon / r.defPlayed) * 100) : 0;
  return `<div class="card" style="margin-bottom:16px">
    <div class="card-head"><h2>Side splits</h2><span class="sub">your rounds on each side</span></div>
    <div class="grid g-2">
      <div class="stat"><div class="k">As attack</div><div class="v">${atkWr}%</div>
        <div class="d">${r.atkWon || 0} of ${r.atkPlayed || 0} rounds won</div></div>
      <div class="stat"><div class="k">As defence</div><div class="v">${defWr}%</div>
        <div class="d">${r.defWon || 0} of ${r.defPlayed || 0} rounds won</div></div>
    </div>
  </div>`;
}

/* ── duels tab ─────────────────────────────── */
function duelCount(c, a, b) {
  for (const d of c.duels) {
    if (d.a === a && d.b === b) return { x: d.ak, y: d.bk };
    if (d.a === b && d.b === a) return { x: d.bk, y: d.ak };
  }
  return { x: 0, y: 0 };
}

function duelsHTML(c) {
  if (!c.duels.length) return '<div class="rep-empty">No duel data.</div>';
  const head = `<div class="duel-row duel-head">
      <span class="duel-name"></span>
      ${c.theirs.map((p) => `<span class="duel-col">${esc((p.name || '?').slice(0, 10))}</span>`).join('')}
    </div>`;
  const rows = c.mine.map((p) => {
    const cells = c.theirs.map((q) => {
      const { x, y } = duelCount(c, p.puuid, q.puuid);
      if (!x && !y) return `<span class="duel-c none">·</span>`;
      const cls = x > y ? 'win' : x < y ? 'loss' : 'even';
      return `<span class="duel-c ${cls}" title="${esc(p.name)} ${x} — ${y} ${esc(q.name)}">${x}<i>:</i>${y}</span>`;
    }).join('');
    return `<div class="duel-row"><span class="duel-name">${esc(p.name || '?')}</span>${cells}</div>`;
  }).join('');

  let best = null;
  let worst = null;
  const mePu = c.me && c.me.puuid;
  for (const q of c.theirs) {
    const { x, y } = duelCount(c, mePu, q.puuid);
    const net = x - y;
    if (x + y < 2) continue;
    if (!best || net > best.net) best = { net, q, x, y };
    if (!worst || net < worst.net) worst = { net, q, x, y };
  }
  const callouts = [];
  if (best && best.net > 0) {
    callouts.push(`<div class="insight good"><div class="ico">↑</div><div><h4>You own ${esc(best.q.name)}</h4><p>${best.x}–${best.y} in duels against them this game.</p></div></div>`);
  }
  if (worst && worst.net < 0) {
    callouts.push(`<div class="insight warn"><div class="ico">↓</div><div><h4>${esc(worst.q.name)} has your number</h4><p>${worst.x}–${worst.y} in duels — they won the matchup.</p></div></div>`);
  }

  return `
    <div class="card">
      <div class="card-head"><h2>Duel matrix</h2><span class="sub">your kills : their kills</span></div>
      <div class="duel-grid">${head}${rows}</div>
      <p class="rep-note">Read a cell as <b>your kills</b> : <b>their kills</b> against that player.</p>
    </div>
    ${callouts.length ? `<div class="grid g-2" style="margin-top:16px">${callouts.join('')}</div>` : ''}`;
}

/* ── advanced tab ──────────────────────────── */
function advancedHTML(c) {
  const head = `<div class="adv-row adv-head">
    <span>Player</span><span>ADR</span><span>DDΔ</span><span>KAST</span><span>FB</span>
    <span>FD</span><span>Trades</span><span>Clutch</span><span>P/D</span>
    <span>2K–5K</span><span>H/B/L</span><span>Dist</span><span>Econ</span><span>Impact</span><span>Rating</span>
  </div>`;
  const row = (p) => {
    const d = c.P[p.puuid] || {};
    const mk = d.mk || [];
    return `<div class="adv-row">
      <span class="adv-p">${p.agentIcon ? `<img src="${esc(p.agentIcon)}" alt="">` : ''}${esc(p.name || '?')}</span>
      <span>${d.adr ?? '—'}</span>
      <span class="${d.dd > 0 ? 'up' : d.dd < 0 ? 'down' : ''}">${signed(d.dd)}</span>
      <span>${d.kast != null ? d.kast + '%' : '—'}</span>
      <span>${d.fb ?? 0}</span>
      <span>${d.fd ?? 0}</span>
      <span>${d.trades ?? 0}</span>
      <span>${d.clutch ?? 0}</span>
      <span>${d.plants ?? 0}/${d.defuses ?? 0}</span>
      <span>${mk[2] || 0}/${mk[3] || 0}/${mk[4] || 0}/${mk[5] || 0}</span>
      <span>${d.hsPct ?? d.hs ?? 0}/${d.bsPct ?? 0}/${d.lsPct ?? 0}</span>
      <span>${d.dist ? d.dist + 'm' : '—'}</span>
      <span>${fmt(d.econ, 1)}</span>
      <span class="adv-score">${d.impact ?? '—'}</span>
      <span class="adv-score">${d.rating ?? '—'}</span>
    </div>`;
  };
  return `<div class="card adv-card">
    <div class="card-head"><h2>Every stat</h2><span class="sub">both teams · from round data</span></div>
    <div class="adv-scroll">
      ${head}
      ${c.mine.map(row).join('')}
      <div class="adv-sep"></div>
      ${c.theirs.map(row).join('')}
    </div>
    <p class="rep-note">H/B/L is your hit distribution (head / body / leg). Dist is average kill distance. Impact and rating are SPECTRE formulas.</p>
  </div>`;
}

/* ═══════════════════════════════════════════════════════════════════════
   DEEP PANELS — records, sessions, insights, per-agent/per-map indexes
   ═══════════════════════════════════════════════════════════════════════ */

let DEEP_INDEX = null;

async function ensureDeep() {
  if (DEEP_INDEX) return DEEP_INDEX;
  const b = await getBaselines();
  if (!b || !b.games || !b.games.length) return null;
  const keys = ['acs', 'adr', 'kast', 'dd', 'hs', 'fb', 'fd', 'trades', 'clutch', 'plants',
    'defuses', 'impact', 'rating', 'kills', 'deaths', 'assists', 'dmg', 'spent'];
  const byAgent = {};
  const byMap = {};
  const put = (bucket, key, g) => {
    if (!key) return;
    const x = bucket[key] = bucket[key] || { games: 0, wins: 0 };
    x.games += 1;
    if (g.won) x.wins += 1;
    for (const k of keys) x[k] = (x[k] || 0) + (Number(g[k]) || 0);
    for (const k of ['atkWon', 'atkPlayed', 'defWon', 'defPlayed']) {
      x[k] = (x[k] || 0) + (Number(g[k]) || 0);
    }
  };
  for (const g of b.games) {
    put(byAgent, g.agent, g);
    put(byMap, g.map, g);
  }
  for (const bucket of [byAgent, byMap]) {
    for (const key of Object.keys(bucket)) {
      const x = bucket[key];
      for (const k of keys) x[k] = x[k] / x.games;
      x.wr = Math.round((x.wins / x.games) * 100);
    }
  }
  DEEP_INDEX = { byAgent, byMap, games: b.matches, list: b.games };
  return DEEP_INDEX;
}

function renderDeepPanels() {
  if (!$('perfRecords')) return;
  if (state.page !== 'performance') return;
  const h = history();
  renderSessions(h);
  renderRecords(h, null);
  getBaselines().then((base) => {
    if (!base || !base.games || !base.games.length) {
      if ($('deepSub')) $('deepSub').textContent = 'needs the game client running';
      if ($('perfDeep')) {
        $('perfDeep').innerHTML = '<div class="rep-empty">Deep metrics (KAST, damage delta, trades, clutches) are read from match details. Launch Valorant and they appear here.</div>';
      }
      return;
    }
    renderRecords(h, base);
    renderInsights(base);
    ensureDeep().then(() => {
      if (state.page === 'agents') renderAgents();
      if (state.page === 'maps') renderMaps();
    });
  });
}

function renderSessions(h) {
  const host = $('perfSessions');
  if (!host) return;
  const byDay = {};
  for (const m of h) {
    if (!m.date) continue;
    const d = String(m.date).slice(0, 10);
    const x = byDay[d] = byDay[d] || { games: 0, wins: 0, acs: 0 };
    x.games += 1;
    if (m.result === 'win') x.wins += 1;
    x.acs += m.acs || 0;
  }
  const rows = Object.entries(byDay).sort((a, b) => b[0].localeCompare(a[0])).slice(0, 6);
  if (!rows.length) {
    host.innerHTML = '<div class="rep-empty">No sessions yet.</div>';
    return;
  }
  host.innerHTML = rows.map(([day, x]) => {
    const wr = Math.round((x.wins / x.games) * 100);
    const label = new Date(`${day}T12:00:00`).toLocaleDateString(undefined, {
      month: 'short', day: 'numeric',
    });
    return `<div class="sess-row">
      <span class="sess-d">${esc(label)}</span>
      <span class="sess-g">${plural(x.games, 'game')}</span>
      <span class="sess-w"><b>${x.wins}</b>W <b>${x.games - x.wins}</b>L</span>
      <span class="sess-a">${Math.round(x.acs / x.games)} ACS</span>
      <i class="sb-bar"><i class="${wr >= 50 ? 'good' : ''}" style="width:${wr}%"></i></i>
    </div>`;
  }).join('');
}

function renderRecords(h, base) {
  const host = $('perfRecords');
  if (!host) return;
  const bestOf = (list, key) => list.reduce((best, m) => {
    if (!best) return m;
    return (Number(m[key]) || 0) > (Number(best[key]) || 0) ? m : best;
  }, null);
  const tiles = [];
  const add = (label, value, sub) => tiles.push({ label, value, sub });

  const topKills = bestOf(h, 'kills');
  if (topKills) add('Most kills', topKills.kills, `${topKills.map} · ${topKills.agent}`);
  const topAcs = bestOf(h, 'acs');
  if (topAcs) add('Highest ACS', topAcs.acs, `${topAcs.map} · ${topAcs.kills}/${topAcs.deaths}`);
  const topHs = bestOf(h, 'hs');
  if (topHs) add('Best headshot game', `${topHs.hs}%`, `${topHs.map} · ${topHs.kills} kills`);
  const streak = longestStreak(h);
  add('Longest win streak', plural(streak, 'win'), 'across tracked games');

  if (base && base.games && base.games.length) {
    const g = base.games;
    const bestAdr = bestOf(g, 'adr');
    if (bestAdr) add('Highest ADR', bestAdr.adr, `${bestAdr.map} · ${bestAdr.agent}`);
    const bestKast = bestOf(g, 'kast');
    if (bestKast) add('Best KAST', `${bestKast.kast}%`, `${bestKast.map} · ${bestKast.rounds} rounds`);
    const bestClutch = bestOf(g, 'clutch');
    if (bestClutch && bestClutch.clutch > 0) add('Most clutches', bestClutch.clutch, `${bestClutch.map} · one game`);
    const bestRating = bestOf(g, 'rating');
    if (bestRating) add('Peak rating', bestRating.rating, `${bestRating.map} · SPECTRE`);
    if ($('recSub')) $('recSub').textContent = `last ${base.matches} matches · round data`;
  } else if ($('recSub')) {
    $('recSub').textContent = 'tracked matches';
  }

  host.innerHTML = `<div class="rec-grid">${tiles.map((t) => `
    <div class="rec-tile">
      <div class="rec-v">${esc(t.value)}</div>
      <div class="rec-k">${esc(t.label)}</div>
      <div class="rec-s">${esc(t.sub)}</div>
    </div>`).join('')}</div>`;
}

function renderInsights(base) {
  const host = $('perfDeep');
  if (!host) return;
  const g = base.games;
  const n = g.length;
  const sum = (k) => g.reduce((a, x) => a + (Number(x[k]) || 0), 0);
  const avg = (k) => sum(k) / n;
  const totalDeaths = sum('deaths');
  const totalRounds = sum('rounds') || 1;

  const out = [];
  const push = (title, body, tone) => out.push({ title, body, tone });

  const kast = avg('kast');
  if (kast >= 72) push('Round contribution is strong', `KAST averages ${Math.round(kast)}% — you are involved in most rounds.`, 'good');
  else if (kast < 62) push('Too many dry rounds', `KAST averages ${Math.round(kast)}%. You are contributing in fewer rounds than the 70% benchmark.`, 'warn');

  const adr = avg('adr');
  if (adr >= 150) push('Damage output carries', `${Math.round(adr)} ADR across ${n} games — above the 150 benchmark.`, 'good');
  else if (adr < 120) push('Damage is light', `${Math.round(adr)} ADR. You are trading less damage than your opponents expect.`, 'warn');

  const dd = avg('dd');
  push('Damage delta',
    `${dd >= 0 ? '+' : ''}${Math.round(dd)} per round. ${dd >= 0 ? 'You out-damage what you take.' : 'You take more damage than you deal — consider earlier rotations.'}`,
    dd >= 0 ? 'good' : 'warn');

  const fb = sum('fb');
  const fd = sum('fd');
  if (fb + fd > 0) {
    const ratio = fb / Math.max(1, fd);
    push('Opening duels', `${fb} first bloods vs ${fd} first deaths (${fx(ratio)}:1). ${ratio >= 1 ? 'You win the opening fight more often than not.' : 'You are losing the opening fight too often.'}`,
      ratio >= 1 ? 'good' : 'warn');
  }

  const trades = sum('trades');
  const tradeRate = totalDeaths ? (trades / totalDeaths) * 100 : 0;
  if (totalDeaths >= 20) {
    push('Trading', `${Math.round(tradeRate)}% of your deaths were avenged by a teammate.`, tradeRate >= 25 ? 'good' : 'warn');
  }

  const clutch = sum('clutch');
  if (clutch > 0) push('Clutches', `${clutch} 1vX rounds won across ${n} games.`, 'good');

  const econ = avg('econ');
  if (econ > 0) push('Economy', `${fx(econ, 1)} damage per 1,000 credits spent.`, econ >= 90 ? 'good' : econ < 60 ? 'warn' : '');

  const dist = g.reduce((a, x) => a + (Number(x.dist) || 0), 0) / Math.max(1, g.filter((x) => x.dist).length);
  if (dist > 0) push('Engagement range', `Average kill distance is ${fx(dist, 1)}m.`, '');

  const roundsPerDeath = totalRounds / Math.max(1, totalDeaths);
  push('Survival', `You last ${fx(roundsPerDeath, 2)} rounds per death.`, roundsPerDeath >= 3 ? 'good' : '');

  if ($('deepSub')) $('deepSub').textContent = `last ${base.matches} matches · ${totalRounds} rounds read`;

  host.innerHTML = out.slice(0, 8).map((i) => `<div class="insight ${i.tone === 'good' ? 'good' : i.tone === 'warn' ? 'warn' : ''}">
    <span class="ico">${i.tone === 'good' ? '+' : i.tone === 'warn' ? '!' : '·'}</span>
    <div><h4>${esc(i.title)}</h4><p>${esc(i.body)}</p>
    <div class="src">From your round data</div></div></div>`).join('');
}
