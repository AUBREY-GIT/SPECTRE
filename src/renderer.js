'use strict';

/* ═══════════════════════════════════════════════
   VALORANT TRACKER — application shell
   Data source: local Valorant client (Rust backend)
   ═══════════════════════════════════════════════ */

const $ = (id) => document.getElementById(id);
const bridge = window.bridge;
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const clamp = (n, a, b) => Math.min(b, Math.max(a, n));
const pct = (a, b) => (b ? Math.round((a / b) * 100) : 0);
const fx = (n, d = 2) => (Number.isFinite(Number(n)) ? Number(n).toFixed(d) : '—');

const state = {
  assets: { tiers: [], agents: {}, maps: {} },
  profile: null,
  log: [],
  settings: {},
  page: 'home',
  prevPage: 'home',
  matchQueue: 'all',
  matchMap: 'all',
  matchAgent: 'all',
  matchResult: 'all',
  matchSort: 'date',
  role: 'all',
  agentSort: 'games',
  overlayOpen: false,
  streamOpen: false,
  notifications: []
};

/* ── asset lookups ─────────────────────────── */
const tierOf = (id) => {
  const t = state.assets.tiers.find((x) => x.id === Number(id));
  if (!t || t.id <= 2) return { id: 0, name: 'Unranked', color: '#656C78', icon: null, small: null };
  return t;
};
const agentOf = (name) => Object.values(state.assets.agents).find((a) => a.n.toLowerCase() === String(name || '').toLowerCase()) || null;
const mapOf = (name) => Object.values(state.assets.maps).find((m) => m.n.toLowerCase() === String(name || '').toLowerCase()) || null;
const NON_TACTICAL = /^(skirmish|gauntlet|basic training|the range)/i;
const isTacticalMap = (n) => !NON_TACTICAL.test(String(n || ''));
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

/* ── toast ─────────────────────────────────── */
let toastTimer;
function toast(msg, ok) {
  const t = $('toast');
  t.textContent = msg;
  t.style.borderLeftColor = ok ? 'var(--success)' : 'var(--accent)';
  t.style.opacity = '1';
  t.style.transform = 'none';
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.style.opacity = '0'; t.style.transform = 'translateY(8px)'; }, 3000);
}

/* ── router ────────────────────────────────── */
const PAGES = {
  hub: 'Game Hub', home: 'Dashboard', matches: 'Matches', live: 'Live', career: 'Career', account: 'Account', agents: 'Agents', maps: 'Maps',
  overwatch: 'Overwatch 2', fortnite: 'Fortnite', r6: 'R6 Siege', cs2: 'CS2', dota: 'Dota 2', lol: 'League of Legends',
  analytics: 'Analytics', weapons: 'Weapons', compare: 'Compare',
  lineups: 'Lineups', crosshairs: 'Crosshairs', database: 'Database',
  skills: 'Skills', performance: 'Performance', goals: 'Goals',
  leaderboards: 'Leaderboards', social: 'Social', settings: 'Settings'
};

function go(page, opts = {}) {
  if (!PAGES[page] && page !== 'detail') return;
  if (page !== 'detail' && page !== state.page) state.prevPage = state.page;
  state.page = page;
  document.querySelectorAll('.page').forEach((p) => p.classList.toggle('active', p.id === `page-${page}`));
  document.querySelectorAll('.nav-item[data-page]').forEach((b) => b.classList.toggle('active', b.dataset.page === page));
  document.querySelectorAll('.bn-item').forEach((b) => b.classList.toggle('active', b.dataset.page === page));
  $('content').scrollTop = 0;
  renderPage(page);
  if (typeof onPageChange === 'function') {
    try { onPageChange(page, opts); } catch (err) { console.warn('onPageChange', err); }
  }
  const presenceOn = !state.settings || state.settings.discordPresence !== false;
  if (presenceOn && window.bridge && bridge.setPresence) {
    try { bridge.setPresence(page, opts.detail || null).catch(() => {}); } catch {}
  }
}
function renderPage(page) {
  if (page === 'skills') renderSkills();
  else if (page === 'performance') renderPerformance();
  else if (page === 'live') renderLive();
  else if (page === 'career') renderCareer();
  else if (page === 'account') renderAccount();
  else if (page === 'agents') renderAgents();
  else if (page === 'maps') renderMaps();
  else if (page === 'analytics') renderAnalytics();
  else if (page === 'goals') renderGoals();
  else if (page === 'compare') renderCompare();
  else if (page === 'weapons') renderWeaponPage();
  else if (page === 'lineups') openLibraryPage(() => renderLineups());
  else if (page === 'crosshairs') openLibraryPage(() => renderCrosshairs());
  else if (page === 'database') openLibraryPage(() => renderDatabase());
}

function openLibraryPage(fn) {
  if (typeof loadLibrary !== 'function') return;
  loadLibrary().then(() => { if (typeof fn === 'function') fn(); });
}

document.querySelectorAll('[data-page]').forEach((b) => b.addEventListener('click', () => go(b.dataset.page)));
document.querySelectorAll('[data-goto]').forEach((b) => b.addEventListener('click', () => go(b.dataset.goto)));

function openDetail(html) {
  $('detailBody').innerHTML = html;
  go('detail', { push: false });
}
$('detailBack').addEventListener('click', () => go(state.prevPage || 'home'));

/* ── data ──────────────────────────────────── */
function history() { return (state.profile && state.profile.history) || []; }

function allMatches() {
  const auto = history();
  const seen = new Set();
  const out = [];
  for (const m of state.log) { seen.add(m.id); out.push(m); }
  for (const m of auto) { if (!seen.has(m.id) && !seen.has(`local-${m.id}`)) out.push(m); }
  return out;
}

function aggBy(key) {
  const out = {};
  for (const m of allMatches()) {
    const k = m[key] || 'Unknown';
    const a = out[k] = out[k] || { games: 0, wins: 0, kills: 0, deaths: 0, assists: 0, acs: 0, hs: 0 };
    a.games++;
    if (m.result === 'win') a.wins++;
    a.kills += m.kills || 0; a.deaths += m.deaths || 0; a.assists += m.assists || 0;
    if ((m.acs || 0) > 0) { a.acs += m.acs; a.acsN = (a.acsN || 0) + 1; }
    if ((m.hs || 0) > 0) { a.hsSum = (a.hsSum || 0) + m.hs; a.hsN = (a.hsN || 0) + 1; }
  }
  for (const k in out) {
    const a = out[k];
    a.wr = pct(a.wins, a.games);
    a.kd = a.deaths ? a.kills / a.deaths : a.kills;
    a.avgAcs = Math.round(a.acs / Math.max(1, a.acsN || 0));
    a.avgHs = Math.round((a.hsSum || 0) / Math.max(1, a.hsN || 0));
  }
  return out;
}

/* ── charts ────────────────────────────────── */
function lineChart(svg, tip, pts, opts) {
  const W = 640, H = opts.height || 190, P = 12;
  if (!pts || pts.length < 2) {
    svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
    svg.innerHTML = `<text x="50%" y="50%" text-anchor="middle" fill="#3A4150" font-size="12" font-family="Barlow Condensed" letter-spacing="1.5">NOT ENOUGH DATA YET</text>`;
    return;
  }
  const vals = pts.map((p) => p.v);
  let min = Math.min(...vals), max = Math.max(...vals);
  const pad = Math.max(1, max - min) * 0.15;
  min -= pad; max += pad;
  const span = Math.max(0.001, max - min);
  const X = (i) => P + (i / (pts.length - 1)) * (W - P * 2);
  const Y = (v) => H - P - ((v - min) / span) * (H - P * 2);
  const accent = opts.color || 'var(--primary)';

  const line = pts.map((p, i) => `${i ? 'L' : 'M'}${X(i).toFixed(1)},${Y(p.v).toFixed(1)}`).join(' ');
  const area = `${line} L${X(pts.length - 1).toFixed(1)},${H} L${X(0).toFixed(1)},${H} Z`;
  const grid = [0.25, 0.5, 0.75].map((f) => `<line x1="0" x2="${W}" y1="${(H * f).toFixed(0)}" y2="${(H * f).toFixed(0)}" stroke="rgba(238,241,236,.07)"/>`).join('');
  const dots = pts.map((p, i) => `<circle cx="${X(i).toFixed(1)}" cy="${Y(p.v).toFixed(1)}" r="3" fill="${p.c || accent}" stroke="#0A0B0E" stroke-width="1.5"/>`).join('');

  svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
  svg.innerHTML = `<defs><linearGradient id="g${opts.id}" x1="0" y1="0" x2="0" y2="1">
    <stop offset="0%" stop-color="${accent}" stop-opacity=".28"/><stop offset="100%" stop-color="${accent}" stop-opacity="0"/>
  </linearGradient></defs>${grid}
  <path d="${area}" fill="url(#g${opts.id})"/>
  <path d="${line}" fill="none" stroke="${accent}" stroke-width="2.2" stroke-linejoin="round" stroke-linecap="round"/>
  ${dots}`;

  if (!tip) return;
  const wrap = svg.parentElement;
  wrap.onmousemove = (e) => {
    const r = svg.getBoundingClientRect();
    const rel = clamp((e.clientX - r.left) / r.width, 0, 1);
    const i = Math.round(rel * (pts.length - 1));
    const p = pts[i];
    if (!p) return;
    tip.textContent = p.label;
    tip.style.left = `${(X(i) / W) * 100}%`;
    tip.style.top = `${(Y(p.v) / H) * 100}%`;
    tip.style.opacity = '1';
  };
  wrap.onmouseleave = () => { tip.style.opacity = '0'; };
}

function ring(el, value, color, label, sub) {
  const C = 2 * Math.PI * 52;
  el.innerHTML = `<svg viewBox="0 0 120 120"><circle class="bg" cx="60" cy="60" r="52"/>
    <circle class="fg" cx="60" cy="60" r="52" stroke="${color}"
      stroke-dasharray="${((clamp(value, 0, 100) / 100) * C).toFixed(1)} ${C.toFixed(1)}"/></svg>
    <div class="in"><b>${label}</b><span>${sub || ''}</span></div>`;
}

/* ═══════════ HOME ═══════════ */
function renderHome() {
  const p = state.profile;
  if (!p) return;
  const r = p.rank || {};
  const tier = tierOf(r.tier);
  const known = (r.tier || 0) >= 3;

  if (tier.icon) { $('rankImg').src = tier.icon; $('rankImg').style.display = 'block'; $('rankFb').style.display = 'none'; }
  else { $('rankImg').style.display = 'none'; $('rankFb').style.display = 'block'; }

  $('rankName').textContent = known ? tier.name : 'Unranked';
  $('rrText').textContent = known ? `${r.rr || 0} RR` : 'No placement';
  const d = known ? (r.change || 0) : 0;
  const rd = $('rrDelta');
  rd.textContent = d ? `${d > 0 ? '+' : ''}${d} RR` : '';
  rd.style.color = d > 0 ? 'var(--success)' : d < 0 ? 'var(--accent)' : 'var(--muted)';
  $('rrBar').style.width = `${known ? clamp(r.rr || 0, 0, 100) : 0}%`;

  $('heroName').textContent = p.name ? `${p.name}#${p.tag}` : 'Your account';
  $('heroLevel').textContent = `Level ${p.level || '—'}`;
  $('heroPeak').textContent = `Peak ${tierOf(r.peakTier).name}`;
  $('heroRegion').textContent = `Region ${String(state.settings.region || 'na').toUpperCase()}`;
  $('heroAct').textContent = 'Competitive';

  const nextTier = tierOf(Math.min(27, (r.tier || 0) + 1));
  $('heroNext').innerHTML = !known
    ? '<span style="color:var(--muted)">Play a ranked game to get placed</span>'
    : r.tier >= 27
      ? '<span style="color:var(--warning)">Radiant — top of the ladder</span>'
      : `Next: <b style="color:var(--text)">${esc(nextTier.name)}</b> in <b style="color:var(--text)">${Math.max(0, 100 - (r.rr || 0))} RR</b>`;

  const s = p.stats || {};
  $('kWinRate').textContent = s.games ? `${s.winRate}%` : '—';
  $('kKD').textContent = s.games ? fx(s.kd) : '—';
  $('kACS').textContent = s.games ? s.acs : '—';
  $('kHS').textContent = s.games ? `${s.hs}%` : '—';

  $('topName').textContent = p.name || '—';
  $('topRank').textContent = known ? tier.name : 'Unranked';
  $('topAvatar').textContent = (p.name || '?').charAt(0).toUpperCase();

  const topAgent = (s.topAgents && s.topAgents[0] && s.topAgents[0].agent) || '';
  const topInfo = topAgent ? agentOf(topAgent) : null;
  const art = $('heroArt');
  if (art) {
    if (topInfo && topInfo.f) {
      art.src = topInfo.f;
      art.style.display = 'block';
    } else {
      art.style.display = 'none';
    }
  }

  const formHost = $('heroForm');
  if (formHost) {
    const recent = history().slice(0, 10).reverse();
    formHost.innerHTML = recent.length
      ? recent.map((m) => {
        const w = m.result === 'win';
        return `<i class="${w ? 'w' : 'l'}" title="${esc(`${m.map} · ${m.score}`)}">${w ? 'W' : 'L'}</i>`;
      }).join('')
      : '';
  }

  renderHomeStats();
  renderScoreCard();
  renderRRChart();
  renderForm();
  renderSession();
  renderRecent();
  renderTopAgents();
  renderTopMaps();
}

/* ── SPECTRE score (TRN-style grades) ──────── */
const SCORE_GRADES = [
  { min: 850, l: 'S', c: 's' },
  { min: 700, l: 'A', c: 'a' },
  { min: 550, l: 'B', c: 'b' },
  { min: 400, l: 'C', c: 'c' },
  { min: -1, l: 'D', c: 'd' }
];
const FACTOR_GRADES = {
  win: [60, 50, 40, 30],
  kast: [80, 72, 64, 55],
  acs: [280, 240, 200, 160],
  dd: [40, 20, 0, -20]
};

function scoreGrade(v) {
  const n = Number(v) || 0;
  return SCORE_GRADES.find((g) => n >= g.min) || SCORE_GRADES[SCORE_GRADES.length - 1];
}

function factorGrade(kind, v) {
  const t = FACTOR_GRADES[kind] || FACTOR_GRADES.acs;
  const n = Number(v) || 0;
  if (n >= t[0]) return 's';
  if (n >= t[1]) return 'a';
  if (n >= t[2]) return 'b';
  if (n >= t[3]) return 'c';
  return 'd';
}

function renderScoreCard() {
  const host = $('scoreCard');
  if (!host) return;
  if (!state.profile) { host.innerHTML = ''; return; }
  const rated = history().filter((m) => Number(m.rating) > 0).slice(0, 10);
  if (!rated.length) {
    host.innerHTML = '<div class="card score-card"><div class="score-main"><span class="score-kicker">SPECTRE score</span><p class="score-of">Play a game with the client open to generate a rating.</p></div></div>';
    return;
  }
  const avg = (arr) => Math.round(arr.reduce((a, b) => a + b, 0) / Math.max(1, arr.length));
  const score = avg(rated.map((m) => Number(m.rating)));
  const g = scoreGrade(score);
  const winRate = Math.round((rated.filter((m) => m.result === 'win').length / rated.length) * 100);
  const acs = avg(rated.map((m) => Number(m.acs) || 0));
  const kastVals = rated.map((m) => Number(m.kast)).filter((v) => v > 0);
  const kast = kastVals.length ? avg(kastVals) : 0;
  const ddVals = rated.map((m) => Number(m.dd)).filter((v) => v !== 0);
  const dd = ddVals.length ? avg(ddVals) : 0;

  const factor = (label, value, kind, txt, max) => {
    const cls = factorGrade(kind, value);
    const w = clamp(Math.round((Math.abs(Number(value)) / max) * 100), 0, 100);
    return `<div class="score-factor">
      <div class="sf-top"><span>${label}</span><i class="grade g-${cls}">${cls.toUpperCase()}</i></div>
      <b>${esc(txt)}</b>
      <div class="bar"><i class="${cls}" style="width:${w}%"></i></div>
    </div>`;
  };

  host.innerHTML = `<div class="card score-card">
    <div class="score-main">
      <span class="score-kicker">SPECTRE score</span>
      <div class="score-big"><b>${score}</b><i class="grade g-${g.c}">${g.l}</i></div>
      <span class="score-of">out of 1000 · last ${rated.length} games</span>
    </div>
    <div class="score-breakdown">
      ${factor('Win rate', winRate, 'win', `${winRate}%`, 100)}
      ${factor('KAST', kast, 'kast', kast ? `${kast}%` : '—', 100)}
      ${factor('ACS', acs, 'acs', String(acs), 350)}
      ${factor('Damage delta', dd, 'dd', `${dd > 0 ? '+' : ''}${dd}`, 60)}
    </div>
  </div>`;
}

function renderHomeStats() {
  const s = (state.profile && state.profile.stats) || {};
  const h = history();
  const games = s.games || 0;
  const wins = s.wins || 0;
  const losses = games - wins;
  const kills = h.reduce((a, m) => a + (m.kills || 0), 0);
  const deaths = h.reduce((a, m) => a + (m.deaths || 0), 0);
  const assists = h.reduce((a, m) => a + (m.assists || 0), 0);
  const per = (n) => (games ? Math.round(n / games) : 0);
  const cards = [
    ['Matches', games, `${wins}W · ${losses}L`, 'accent'],
    ['Kills', kills, `${per(kills)} per game`, ''],
    ['Assists', assists, `${per(assists)} per game`, ''],
    ['Deaths', deaths, `${fx(kills / Math.max(1, deaths))} K/D`, ''],
  ];

  $('statCards').innerHTML = cards.map(([k, v, d, cls]) =>
    `<div class="stat ${cls}"><div class="k">${k}</div><div class="v">${esc(v)}</div><div class="d">${esc(d)}</div></div>`).join('');
}

function renderRRChart() {
  const p = state.profile;
  let hist = (p.rrHistory || []).slice();
  if (hist.length < 2 && history().length) {
    hist = history().slice().reverse().map((m) => ({ tier: m.rankAfter || 0, rr: 0, change: m.rrChange || 0, name: tierOf(m.rankAfter || 0).name }));
  }
  const pts = hist.map((x) => ({
    v: x.tier * 100 + x.rr,
    label: `${x.name} · ${x.rr} RR${x.change ? ` (${x.change > 0 ? '+' : ''}${x.change})` : ''}`,
    c: x.change > 0 ? 'var(--success)' : x.change < 0 ? 'var(--accent)' : '#6BA6FF'
  }));
  lineChart($('rrChart'), $('rrTip'), pts, { id: 'rr', color: 'var(--primary)' });
  $('rrSub').textContent = pts.length ? `${pts.length} ranked updates` : '';
  $('rrAxis').innerHTML = hist.length
    ? `<span>${esc(hist[0].name)} · ${hist[0].rr || 0} RR</span><span>${esc(hist[hist.length - 1].name)} · ${hist[hist.length - 1].rr || 0} RR</span>` : '';
}

function renderForm() {
  const list = history().slice(0, 14);
  if (!list.length) { $('formStrip').innerHTML = '<span style="color:var(--muted);font-size:11.5px">No games yet.</span>'; $('formSub').textContent = ''; return; }
  $('formStrip').innerHTML = list.map((m) => {
    const w = m.result === 'win';
    return `<div class="fp ${w ? 'w' : 'l'}" title="${esc(`${m.map} · ${m.score} · ${m.kills}/${m.deaths}/${m.assists}`)}">${w ? 'W' : 'L'}</div>`;
  }).join('');
  const w = list.filter((m) => m.result === 'win').length;
  $('formSub').textContent = `${w}W · ${list.length - w}L`;
}

function renderSession() {
  const list = history().slice(0, 5);
  const wins = list.filter((m) => m.result === 'win').length;
  const rr = list.reduce((a, m) => a + (Number(m.rrChange) || 0), 0);
  const acs = list.length ? Math.round(list.reduce((a, m) => a + (m.acs || 0), 0) / list.length) : 0;
  const items = [
    ['Wins', wins, ''],
    ['Losses', list.length - wins, ''],
    ['Net RR', `${rr > 0 ? '+' : ''}${rr}`, rr > 0 ? 'var(--success)' : rr < 0 ? 'var(--accent)' : ''],
    ['ACS', acs || '—', '']
  ];
  $('sessionGrid').innerHTML = items.map(([k, v, c]) =>
    `<div class="stat" style="padding:10px 12px"><div class="k">${k}</div><div class="v" style="font-size:20px;${c ? `color:${c}` : ''}">${esc(v)}</div></div>`).join('');
}

function matchRowHTML(m) {
  const w = m.result === 'win';
  const map = mapOf(m.map);
  const ag = agentOf(m.agent);
  const rr = Number(m.rrChange) || 0;
  const score = (!m.score || m.score === '0-0') ? '—' : m.score;
  const t = tierOf(m.rankAfter || 0);
  const kd = (m.kills || 0) / Math.max(1, m.deaths || 1);
  const when = m.date
    ? new Date(m.date).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })
    : '';
  const badge = m.mvp ? 'MVP' : (m.placement > 1 ? ord(m.placement) : '');
  const perf = Number(m.rating) || 0;
  const pg = perf ? scoreGrade(perf) : null;
  const adr = Number(m.adr) || 0;
  return `<div class="row row-match" data-match="${esc(m.id)}" title="${rr ? `RR ${rr > 0 ? '+' : ''}${rr}` : ''}">
    <span class="rtag ${w ? 'w' : 'l'}">${w ? 'WIN' : 'LOSS'}</span>
    <span class="cell-map">
      ${map && map.l ? `<img class="thumb" src="${esc(map.l)}" alt="">` : '<span class="thumb"></span>'}
      <span><div class="n">${esc(m.map)}</div><div class="m">${esc(when)}${m.mode ? ` · ${esc(m.mode)}` : ''}</div></span>
    </span>
    <span class="mh-score"><b>${esc(score)}</b>${badge ? `<em class="${m.mvp ? 'mvp' : ''}">${badge}</em>` : ''}</span>
    <span class="mh-rank">${t.small ? `<img src="${esc(t.small)}" alt="">` : ''}</span>
    <span class="mh-perf">${perf ? `<i class="grade g-${pg.c}">${pg.l}</i><b>${perf}</b>` : '—'}</span>
    <span class="cell-agent">${ag && ag.i ? `<img src="${esc(ag.i)}" alt="">` : ''}<span>${esc(m.agent)}</span></span>
    <span class="kda"><b>${m.kills}</b> / <b>${m.deaths}</b> / <b>${m.assists}</b></span>
    <span class="num">${fx(kd)}</span>
    <span class="num mut">${m.hs ? `${m.hs}%` : '—'}</span>
    <span class="num mut">${adr || '—'}</span>
    <span class="num">${m.acs > 0 ? m.acs : '—'}</span>
    <span class="mh-menu">⋮</span>
  </div>`;
}

function ord(n) {
  const v = Number(n) || 0;
  if (v === 1) return '1st';
  if (v === 2) return '2nd';
  if (v === 3) return '3rd';
  return `${v}th`;
}

function bindMatchRows(root) {
  root.querySelectorAll('[data-match]').forEach((r) => r.addEventListener('click', () => openMatchDetail(r.dataset.match)));
}

/* ═══════════ LIVE ═══════════ */
let livePoll = null;
let LIVE_DATA = null;
let LIVE_STATS = null;
let LIVE_PARTY = null;
let LIVE_STATS_MATCH = null;
let LIVE_STATS_BUSY = false;

function liveGrade(kind, v) {
  const t = {
    kast: [75, 68, 60, 50],
    srv: [70, 62, 55, 45],
    hs: [30, 24, 18, 12]
  }[kind] || [100, 80, 60, 40];
  const n = Number(v) || 0;
  if (n >= t[0]) return 'good';
  if (n < t[3]) return 'bad';
  return '';
}

async function ensureLiveStats(players, matchId) {
  if (LIVE_STATS_BUSY) return;
  if (LIVE_STATS_MATCH === matchId && LIVE_STATS) return;
  LIVE_STATS_BUSY = true;
  try {
    const res = await bridge.getLiveStats(players.map((p) => p.puuid));
    LIVE_STATS = {};
    (res.stats || []).forEach((s) => { if (s && s.puuid) LIVE_STATS[s.puuid] = s; });
    LIVE_PARTY = new Set(res.party || []);
    LIVE_STATS_MATCH = matchId;
  } catch {
    LIVE_STATS = {};
  }
  LIVE_STATS_BUSY = false;
  if (state.page === 'live' && LIVE_DATA) drawLive();
}

function liveStat(p, key) {
  const s = LIVE_STATS && LIVE_STATS[p.puuid];
  return s && s.matches ? s[key] : null;
}

function liveRow(p) {
  const s = LIVE_DATA || {};
  const st = (LIVE_STATS && LIVE_STATS[p.puuid]) || null;
  const t = tierOf(p.tier || (p.stats && p.stats.tier) || 0);
  const level = p.accountLevel || (p.stats && p.stats.level) || 0;
  const isParty = LIVE_PARTY && LIVE_PARTY.has(p.puuid);
  const stat = (k, fallback) => (st && st.matches ? st[k] : fallback);
  const kills = stat('kills', 0);
  const deaths = stat('deaths', 0);
  const diff = st && st.matches ? kills - deaths : null;
  const kd = stat('kd', null);
  const kpr = stat('kpr', null);
  const adr = stat('adr', null);
  const kast = stat('kast', null);
  const srv = stat('srv', null);
  const hs = stat('hs', null);
  const clutch = stat('clutch', null);

  return `<div class="lvt-row ${isParty ? 'party' : ''}">
    <div class="lvt-agent">
      <span class="lvt-lvl">${level || '—'}</span>
      ${p.agentIcon ? `<img src="${esc(p.agentIcon)}" alt="">` : ''}
      <span class="lvt-name">${esc(p.label || p.name || 'Player')}${isParty ? '<i class="party-tag">PARTY</i>' : ''}</span>
    </div>
    <div class="lvt-rank">${t.small ? `<img src="${esc(t.small)}" alt="">` : ''}</div>
    <div class="lvt-kd">
      ${st && st.matches ? `<b>${kills}-${deaths}</b><em class="${diff >= 0 ? 'up' : 'down'}">${diff > 0 ? '+' : ''}${diff}</em>` : '<span class="lvt-dash">—</span>'}
    </div>
    <div class="lvt-n">${stat('assists', '—')}</div>
    <div class="lvt-n">${st && st.matches ? `${st.fb}-${st.fd}` : '—'}</div>
    <div class="lvt-n ${kd >= 1 ? 'good' : kd != null && kd < 0.8 ? 'bad' : ''}">${kd != null ? fx(kd) : '—'}</div>
    <div class="lvt-n">${kpr != null ? fx(kpr) : '—'}</div>
    <div class="lvt-n">${adr ?? '—'}</div>
    <div class="lvt-n ${liveGrade('kast', kast)}">${kast != null ? `${kast}%` : '—'}</div>
    <div class="lvt-n ${liveGrade('srv', srv)}">${srv != null ? `${srv}%` : '—'}</div>
    <div class="lvt-n ${liveGrade('hs', hs)}">${hs != null ? `${hs}%` : '—'}</div>
    <div class="lvt-n">${clutch ?? '—'}</div>
  </div>`;
}

function teamAvg(list, key) {
  if (!LIVE_STATS) return null;
  const vals = list.map((p) => LIVE_STATS[p.puuid]).filter((s) => s && s.matches);
  if (!vals.length) return null;
  return vals.reduce((a, s) => a + (Number(s[key]) || 0), 0) / vals.length;
}

function matchupBar(mine, theirs) {
  const kdM = teamAvg(mine, 'kd'), kdT = teamAvg(theirs, 'kd');
  const wrM = teamAvg(mine, 'winRate'), wrT = teamAvg(theirs, 'winRate');
  const acsM = teamAvg(mine, 'acs'), acsT = teamAvg(theirs, 'acs');
  const cmp = (a, b, fmt) => {
    if (a == null || b == null) return '<span class="mu-pill">—</span><span class="mu-pill">—</span>';
    return `<span class="mu-pill ${a >= b ? 'up' : 'down'}">${fmt(a)}</span><span class="mu-pill ${b >= a ? 'up' : 'down'}">${fmt(b)}</span>`;
  };
  return `<div class="lvt-matchup">
    <div class="mu-label"><b>MATCHUP</b><span>last 5 games · avg</span></div>
    <div class="mu-group"><span class="mu-k">K/D</span>${cmp(kdM, kdT, (v) => fx(v))}</div>
    <div class="mu-group"><span class="mu-k">WIN %</span>${cmp(wrM, wrT, (v) => `${Math.round(v)}%`)}</div>
    <div class="mu-group"><span class="mu-k">ACS</span>${cmp(acsM, acsT, (v) => Math.round(v))}</div>
  </div>`;
}

function liveTable(label, list, score) {
  return `<div class="card lvt-card">
    <div class="card-head"><h2>${label}</h2><span class="sub">${score != null ? `${score} rounds` : `${list.length} players`}</span></div>
    <div class="lvt-scroll">
      <div class="lvt-head">
        <span>Agent</span><span>Rank</span><span>K-D</span><span>A</span><span>FK-FD</span>
        <span>K/D</span><span>KPR</span><span>ADR</span><span>KAST</span><span>SRV</span><span>HS%</span><span>1vX</span>
      </div>
      ${list.map(liveRow).join('')}
    </div>
  </div>`;
}

function drawLive() {
  const host = $('liveBody');
  if (!host) return;
  const d = LIVE_DATA;
  if (!d) {
    $('liveSub').textContent = 'No match in progress.';
    host.innerHTML = `<div class="card live-empty">
      <div class="live-empty-icon">◎</div>
      <h3>No match in progress</h3>
      <p>Queue into Valorant and this page fills in automatically — agent-select scouting first, then the live scoreboard with per-player stats.</p>
      <p class="stat-hint">Reads the local client only. Nothing is uploaded.</p>
    </div>`;
    return;
  }
  const players = d.players || [];
  const mine = players.filter((p) => p.team === d.myTeam);
  const theirs = players.filter((p) => p.team !== d.myTeam);
  const other = d.myTeam === 'Blue' ? 'Red' : 'Blue';
  const scores = d.scores || {};
  const inGame = d.phase === 'in-game';
  const known = scores[d.myTeam] != null || scores[other] != null;
  const partyCount = LIVE_PARTY ? LIVE_PARTY.size : 0;

  $('liveSub').textContent = `${d.map || 'Unknown map'} · ${String(d.mode || '').toUpperCase()} · ${inGame ? 'in game' : 'agent select'}${partyCount > 1 ? ` · ${partyCount}-stack` : ''}`;
  if (window.bridge && bridge.setPresence && (!state.settings || state.settings.discordPresence !== false)) {
    try { bridge.setPresence('live', `${d.map || 'Live match'} · ${inGame ? 'in game' : 'agent select'}`).catch(() => {}); } catch {}
  }

  host.innerHTML = `
    <div class="card live-score">
      <div class="ls-team"><span>${esc(d.myTeam || 'Blue')} · You</span><b>${known ? (scores[d.myTeam] ?? 0) : '—'}</b></div>
      <div class="ls-mid"><span>${esc(d.map || 'Unknown map')}</span><small>${inGame ? (known ? 'in game' : 'score not exposed') : 'agent select'}</small></div>
      <div class="ls-team right"><span>${esc(other)}</span><b>${known ? (scores[other] ?? 0) : '—'}</b></div>
    </div>
    ${matchupBar(mine, theirs)}
    ${LIVE_STATS_BUSY ? '<div class="lvt-loading">Reading each player\'s last 5 games…</div>' : ''}
    ${liveTable('Your team', mine, known ? (scores[d.myTeam] ?? 0) : null)}
    ${liveTable('Opponents', theirs, known ? (scores[other] ?? 0) : null)}
    <p class="stat-hint" style="margin-top:12px">Stats are each player's last 5 matches: K/D, KPR, ADR, KAST, survival, headshot and 1vX. Party members are marked PARTY.</p>`;
}

function renderLive() {
  const host = $('liveBody');
  if (!host) return;
  const load = async () => {
    try {
      const d = await bridge.getLive();
      LIVE_DATA = d;
      const dot = $('navLiveDot');
      if (dot) dot.classList.toggle('on', !!d);
      const badge = $('liveBadge');
      if (badge) badge.style.display = d ? 'inline-flex' : 'none';
      if (d && d.matchId && d.matchId !== LIVE_STATS_MATCH) {
        LIVE_STATS = null;
        LIVE_PARTY = null;
      }
      drawLive();
      if (d && d.players && d.players.length) {
        ensureLiveStats(d.players, d.matchId);
      }
    } catch {
      LIVE_DATA = null;
      drawLive();
      $('liveSub').textContent = 'Riot client not ready.';
    }
  };
  load();
  const btn = $('btnLiveRefresh');
  if (btn && !btn.__bound) {
    btn.__bound = true;
    btn.addEventListener('click', load);
  }
  if (!livePoll) {
    livePoll = setInterval(() => {
      if (state.page !== 'live') {
        clearInterval(livePoll);
        livePoll = null;
        return;
      }
      load();
    }, 8000);
  }
}
function renderRecent() {
  const list = history().slice(0, 6);
  const host = $('recentRows');
  host.innerHTML = list.length ? list.map(matchRowHTML).join('') : '<div style="padding:16px;color:var(--muted);font-size:12px">No recent matches.</div>';
  bindMatchRows(host);
}

function renderTopAgents() {
  const agg = aggBy('agent');
  const rows = Object.entries(agg).sort((a, b) => b[1].games - a[1].games).slice(0, 4);
  const host = $('topAgents');
  if (!rows.length) { host.innerHTML = '<span style="color:var(--muted);font-size:11.5px">No games yet.</span>'; return; }
  const max = rows[0][1].games;
  host.innerHTML = rows.map(([name, a]) => {
    const info = agentOf(name);
    return `<div class="mini-row">
      ${info && info.i ? `<img src="${esc(info.i)}" alt="">` : '<span></span>'}
      <span><div class="nm">${esc(name)}</div><div class="sm">${plural(a.games, "game")} · ${a.wins}W</div></span>
      <span class="bar" style="height:5px"><i style="width:${Math.round((a.games / max) * 100)}%;background:var(--text-2)"></i></span>
      <span class="num">${a.wr}%</span>
    </div>`;
  }).join('');
}

function renderTopMaps() {
  const agg = aggBy('map');
  const rows = Object.entries(agg).filter(([n]) => isTacticalMap(n)).sort((a, b) => b[1].games - a[1].games).slice(0, 4);
  const host = $('topMaps');
  if (!rows.length) { host.innerHTML = '<span style="color:var(--muted);font-size:11.5px">No games yet.</span>'; return; }
  host.innerHTML = rows.map(([name, a]) =>
    `<div class="mini-row">
      <span></span>
      <span><div class="nm">${esc(name)}</div><div class="sm">${plural(a.games, "game")}</div></span>
      <span class="bar green" style="height:5px"><i style="width:${a.wr}%"></i></span>
      <span class="num">${a.wr}%</span>
    </div>`).join('');
}

/* ═══════════ MATCHES ═══════════ */
function filteredMatches() {
  let list = allMatches().filter((m) => {
    if (state.matchQueue !== 'all' && String(m.mode || '').toLowerCase() !== state.matchQueue) return false;
    if (state.matchMap !== 'all' && m.map !== state.matchMap) return false;
    if (state.matchAgent !== 'all' && m.agent !== state.matchAgent) return false;
    if (state.matchResult !== 'all' && m.result !== state.matchResult) return false;
    return true;
  });
  const sorters = {
    date: (a, b) => String(b.date || '').localeCompare(String(a.date || '')),
    acs: (a, b) => (b.acs || 0) - (a.acs || 0),
    kd: (a, b) => ((b.kills || 0) / Math.max(1, b.deaths || 1)) - ((a.kills || 0) / Math.max(1, a.deaths || 1)),
    rr: (a, b) => (b.rrChange || 0) - (a.rrChange || 0)
  };
  return list.sort(sorters[state.matchSort] || sorters.date);
}

function renderMatches() {
  const list = filteredMatches();
  const games = list.length;
  const wins = list.filter((m) => m.result === 'win').length;
  const kills = list.reduce((a, m) => a + (m.kills || 0), 0);
  const deaths = list.reduce((a, m) => a + (m.deaths || 0), 0);
  const assists = list.reduce((a, m) => a + (m.assists || 0), 0);
  const hs = games ? Math.round(list.reduce((a, m) => a + (m.hs || 0), 0) / games) : 0;
  const mvps = list.filter((m) => m.mvp).length;
  const kd = deaths ? kills / deaths : kills;

  $('matchSummary').innerHTML = `
    <div class="mh-kicker">LAST ${games} MATCHES</div>
    <div class="mh-metrics">
      <span>K/D <b>${deaths ? fx(kd) : '—'}</b></span>
      <span>K/D/A <b>${kills}/${deaths}/${assists}</b></span>
      <span>HS% <b>${hs}%</b></span>
      <span>WIN% <b>${games ? pct(wins, games) : 0}%</b></span>
      <span>W/L <b>${wins}/${games - wins}</b></span>
      <span>MVPs <b>${mvps}</b></span>
    </div>`;

  const host = $('matchRows');
  host.innerHTML = games ? list.map(matchRowHTML).join('') : '<div style="padding:22px;color:var(--muted);font-size:12px">No matches for these filters.</div>';
  bindMatchRows(host);
  $('matchSub').textContent = `${allMatches().length} games synced`;
}

function fillMatchFilters() {
  const maps = [...new Set(allMatches().map((m) => m.map))].sort();
  const agents = [...new Set(allMatches().map((m) => m.agent))].sort();
  $('matchMapFilter').innerHTML = '<option value="all">All maps</option>' + maps.map((m) => `<option value="${esc(m)}">${esc(m)}</option>`).join('');
  $('matchAgentFilter').innerHTML = '<option value="all">All agents</option>' + agents.map((a) => `<option value="${esc(a)}">${esc(a)}</option>`).join('');
}

/* ═══════════ CAREER ═══════════ */
let careerCache = null;

const QUEUE_LABELS = {
  competitive: 'Competitive', unrated: 'Unrated', swiftplay: 'Swiftplay',
  spikerush: 'Spike Rush', deathmatch: 'Deathmatch', onefa: 'Replication',
  ggteam: 'Escalation', hurm: 'Hurm', snowball: 'Snowball Fight',
  skirmish2v2: 'Skirmish 2v2', skirmishascension1v1: 'Ascension 1v1',
  skirmishascension2v2: 'Ascension 2v2', abilitydraftarena: 'Ability Draft',
  dodgeball: 'Dodgeball', fortcollins: 'Fort Collins', valaram: 'Valaram',
  seeding: 'Seeding'
};

function seasonOf(id) {
  return (state.assets.seasons || {})[id] || null;
}
function seasonName(id) {
  const act = seasonOf(id);
  if (!act) return 'Unknown act';
  const parent = act.p ? seasonOf(act.p) : null;
  return parent ? `${parent.n} · ${act.n}` : act.n;
}
function queueLabel(q) {
  return QUEUE_LABELS[q] || String(q).replace(/([a-z])([A-Z0-9])/g, '$1 $2').replace(/^./, (c) => c.toUpperCase());
}
function penaltyLabel(p) {
  const w = p.WarningEffect && p.WarningEffect.WarningType;
  if (w) return w.replace(/_/g, ' ').toLowerCase().replace(/^./, (c) => c.toUpperCase());
  if (p.GameBanEffect) return 'Game ban';
  if (p.QueueRestrictionEffect) return 'Queue restriction';
  if (p.RankedRatingPenaltyEffect) return 'Ranked rating penalty';
  if (p.RemoveRankRewardsEffect) return 'Rank rewards removed';
  if (p.XPMultiplierEffect) return 'XP reduced';
  return 'Restriction';
}

async function renderCareer(force) {
  const host = $('careerBody');
  if (!host) return;
  const btn = $('btnCareerRefresh');
  if (btn && !btn.__bound) {
    btn.__bound = true;
    btn.addEventListener('click', () => renderCareer(true));
  }
  if (force) careerCache = null;
  if (!careerCache) {
    host.innerHTML = '<div class="card" style="padding:48px;text-align:center;color:var(--muted);font-size:12.5px">Reading your account from the client…</div>';
    try {
      careerCache = await bridge.getCareer();
    } catch (e) {
      host.innerHTML = `<div class="card" style="padding:40px;text-align:center;color:var(--muted)">Could not read the account: ${esc(e.message || e)}</div>`;
      return;
    }
  }
  drawCareer(careerCache);
}

function drawCareer(c) {
  const host = $('careerBody');
  const acts = (c.acts || []).slice().sort((a, b) => (seasonOf(b.seasonId)?.s || 0) - (seasonOf(a.seasonId)?.s || 0));
  const current = acts.find((a) => a.seasonId === c.currentSeason) || acts[0] || null;
  const curTier = tierOf(current ? current.tier : 0);
  const curWins = current ? current.wins : 0;
  const curGames = current ? current.games : 0;
  const firstWin = c.firstWinAt ? new Date(c.firstWinAt) : null;

  const account = `<div class="card">
    <div class="card-head"><h2>Account</h2><span class="sub">${esc(c.derankProtected || '')}</span></div>
    <div class="career-level"><span>Level</span><b>${c.level || '—'}</b></div>
    <div class="career-rows">
      <div><span>XP</span><b>${(c.xp || 0).toLocaleString()}</b></div>
      <div><span>First win</span><b>${firstWin ? (firstWin > new Date() ? 'Available' : 'Used') : '—'}</b></div>
      <div><span>Leaderboard</span><b>${c.leaderboardAnon ? 'Anonymous' : 'Public'}</b></div>
    </div>
  </div>`;

  const actCard = current ? `<div class="card">
    <div class="card-head"><h2>Current act</h2><span class="sub">${esc(seasonName(current.seasonId))}</span></div>
    <div class="career-act">
      ${curTier.small ? `<img src="${esc(curTier.small)}" alt="">` : ''}
      <div class="career-act-main"><b>${esc(curTier.name)}</b><span>${current.rr || 0} RR</span></div>
      <div class="career-act-wr">${curGames ? Math.round((curWins / curGames) * 100) : 0}%<small>${curWins}W · ${curGames - curWins}L</small></div>
    </div>
  </div>` : '';

  const missions = `<div class="card">
    <div class="card-head"><h2>Weekly missions</h2><span class="sub">${c.missions ? `${c.missions.done}/${c.missions.total}` : '—'}</span></div>
    <div class="career-missions">
      <div class="bar"><i style="width:${c.missions && c.missions.total ? Math.round((c.missions.done / c.missions.total) * 100) : 0}%"></i></div>
      <p class="stat-hint">${c.missions ? `${Math.max(0, c.missions.total - c.missions.done)} remaining this week` : 'No mission data.'}</p>
    </div>
  </div>`;

  const actRows = acts.filter((a) => a.games > 0).map((a) => {
    const t = tierOf(a.tier);
    const wr = a.games ? Math.round((a.wins / a.games) * 100) : 0;
    const peak = Math.max(a.tier || 0, ...Object.keys(a.winsByTier || {}).map(Number));
    return `<div class="career-row">
      <span class="cr-name">${esc(seasonName(a.seasonId))}</span>
      <span class="cr-rank">${t.small ? `<img src="${esc(t.small)}" alt="">` : ''}<span>${esc(t.name)}</span></span>
      <span class="cr-num">${a.rr || 0}</span>
      <span class="cr-num">${a.wins}/${a.games}</span>
      <span class="cr-num">${wr}%</span>
      <span class="cr-num mut">${peak ? esc(tierOf(peak).name) : '—'}</span>
    </div>`;
  }).join('');

  const queueRows = (c.queues || []).filter((q) => q.games > 0).map((q) => {
    const tracked = q.queue === 'competitive' || q.wins > 0;
    const wr = tracked && q.games ? Math.round((q.wins / q.games) * 100) : 0;
    return `<div class="career-row q">
      <span class="cr-name">${esc(queueLabel(q.queue))}</span>
      <span class="cr-num">${q.games}</span>
      <span class="cr-num">${tracked ? q.wins : '—'}</span>
      <span class="cr-num">${tracked ? `${wr}%` : '—'}</span>
      <span class="cr-bar"><i style="width:${wr}%"></i></span>
    </div>`;
  }).join('');

  const contracts = (c.contracts || []).slice().sort((a, b) => b.level - a.level).map((ct) => {
    const def = (state.assets.contracts || {})[ct.id] || null;
    const agent = def && def.a ? (state.assets.agents || {})[def.a] : null;
    const name = agent ? agent.n : (def ? def.n : 'Contract');
    return `<div class="career-row k">
      <span class="cr-name">${agent && agent.i ? `<img src="${esc(agent.i)}" alt="">` : ''}${esc(name)}</span>
      <span class="cr-num">Lv ${ct.level}</span>
      <span class="cr-num mut">${(ct.xp || 0).toLocaleString()} XP</span>
    </div>`;
  }).join('');

  const penalties = (c.penalties || []).map((p) => `<div class="career-penalty">! ${esc(penaltyLabel(p))}${p.Expiry ? ` · expires ${esc(new Date(p.Expiry).toLocaleDateString())}` : ''}</div>`).join('');

  const xpRows = (c.xpHistory || []).slice(0, 6).map((h) => `<div class="career-row x">
    <span class="cr-name">${h.at ? esc(new Date(h.at).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })) : '—'}</span>
    <span class="cr-num">+${h.delta || 0}</span>
    <span class="cr-num mut">Lv ${h.level || 0}</span>
  </div>`).join('');

  host.innerHTML = `
    <div class="grid g-3" style="margin-bottom:16px">${account}${actCard}${missions}</div>
    <div class="grid g-main">
      <div class="card">
        <div class="card-head"><h2>Rank by act</h2><span class="sub">${acts.length} acts</span></div>
        <div class="career-head"><span>Act</span><span>Rank</span><span>RR</span><span>W/G</span><span>Win%</span><span>Peak</span></div>
        ${actRows || '<div class="rep-empty">No act history.</div>'}
      </div>
      <div class="card">
        <div class="card-head"><h2>Queues</h2><span class="sub">all time</span></div>
        <div class="career-head q"><span>Queue</span><span>Games</span><span>Wins</span><span>Win%</span><span></span></div>
        ${queueRows || '<div class="rep-empty">No queue data.</div>'}
        <p class="stat-hint" style="margin-top:12px">Riot only records wins for Competitive; other queues report games played.</p>
      </div>
    </div>
    <div class="grid g-2" style="margin-top:16px">
      <div class="card">
        <div class="card-head"><h2>Contracts</h2><span class="sub">${(c.contracts || []).length}</span></div>
        ${contracts || '<div class="rep-empty">No contracts returned.</div>'}
      </div>
      <div class="card">
        <div class="card-head"><h2>Recent XP &amp; restrictions</h2></div>
        ${penalties || '<div class="stat-hint" style="margin-bottom:12px">No active restrictions.</div>'}
        ${xpRows || '<div class="rep-empty">No XP history.</div>'}
      </div>
    </div>
    <p class="stat-hint" style="margin-top:14px">Read from the local Riot client: MMR, account XP, contracts and restrictions. The loadout endpoint returns 404 on this client build, so skins are not shown.</p>
  `;
}

/* ═══════════ AGENTS ═══════════ */
function renderAgents() {
  const agg = aggBy('agent');
  const deep = (typeof DEEP_INDEX !== 'undefined' && DEEP_INDEX) ? DEEP_INDEX.byAgent : null;
  if (!deep && typeof ensureDeep === 'function' && state.page === 'agents') {
    ensureDeep().then(() => { if (state.page === 'agents') renderAgents(); });
  }
  let rows = Object.entries(agg).map(([name, a]) => ({ name, a, info: agentOf(name) }));
  if (state.role !== 'all') rows = rows.filter((r) => r.info && r.info.r === state.role);
  const sorters = {
    games: (x, y) => y.a.games - x.a.games,
    wr: (x, y) => y.a.wr - x.a.wr,
    acs: (x, y) => y.a.avgAcs - x.a.avgAcs,
    kd: (x, y) => y.a.kd - x.a.kd
  };
  rows.sort(sorters[state.agentSort] || sorters.games);

  const host = $('agentGrid');
  if (!rows.length) { host.innerHTML = '<div style="padding:30px;color:var(--muted)">No agent data yet.</div>'; return; }

  host.innerHTML = rows.map(({ name, a, info }) => {
    const accent = info && info.g && info.g[0] ? `#${String(info.g[0]).slice(0, 6)}` : '#FF4655';
    const C = 2 * Math.PI * 15;
    const d = deep && deep[name];
    return `<div class="agent-card" data-agent="${esc(name)}" style="--accent-2:${accent}44">
      <div class="glow"></div>
      ${info && info.f ? `<img class="card-art" style="position:absolute;right:-8px;bottom:-30px;height:150px;width:auto;opacity:.13;pointer-events:none;z-index:0" src="${esc(info.f)}" alt="" aria-hidden="true">` : ''}
      <svg class="donut" viewBox="0 0 36 36"><circle class="bg" cx="18" cy="18" r="15"/>
        <circle class="fg ${a.wr < 50 ? 'low' : ''}" cx="18" cy="18" r="15"
          stroke-dasharray="${((a.wr / 100) * C).toFixed(1)} ${C.toFixed(1)}"/></svg>
      <span class="donut-txt">${a.wr}%</span>
      ${info && info.i ? `<img class="portrait" src="${esc(info.i)}" alt="">` : '<span class="portrait"></span>'}
      <div class="body">
        <div class="an">${esc(name)}</div>
        <div class="ar">${esc(info ? info.r : '')} · ${plural(a.games, 'game')}</div>
        <div class="as">
          <span>K/D <b>${fx(a.kd)}</b></span><span>ACS <b>${a.avgAcs}</b></span>
          <span>HS <b>${a.avgHs}%</b></span><span>Wins <b>${a.wins}</b></span>
          ${d ? `<span>ADR <b>${Math.round(d.adr)}</b></span><span>KAST <b>${Math.round(d.kast)}%</b></span>` : ''}
        </div>
      </div>
    </div>`;
  }).join('');

  host.querySelectorAll('[data-agent]').forEach((c) => c.addEventListener('click', () => openAgentDetail(c.dataset.agent)));
}

function openAgentDetail(name) {
  const a = aggBy('agent')[name];
  const info = agentOf(name);
  if (!a) return;
  const games = history().filter((m) => m.agent === name);
  const mapAgg = {};
  for (const m of games) {
    const k = m.map;
    const x = mapAgg[k] = mapAgg[k] || { games: 0, wins: 0, acs: 0 };
    x.games++; if (m.result === 'win') x.wins++; x.acs += m.acs || 0;
  }
  const maps = Object.entries(mapAgg).sort((x, y) => y[1].games - x[1].games);

  openDetail(`
    <div class="page-head" style="margin-bottom:16px">
      <div style="display:flex;align-items:center;gap:16px">
        ${info && info.i ? `<img src="${esc(info.i)}" style="width:64px;height:64px;object-fit:contain" alt="">` : ''}
        <div>
          <h1>${esc(name)}</h1>
          <p>${esc(info ? info.r : 'Agent')} · ${a.games} games tracked</p>
        </div>
      </div>
    </div>
    <div class="grid g-4" style="margin-bottom:14px">
      <div class="stat accent"><div class="k">Win rate</div><div class="v">${a.wr}%</div><div class="d">${a.wins}W · ${a.games - a.wins}L</div></div>
      <div class="stat"><div class="k">K/D</div><div class="v">${fx(a.kd)}</div><div class="d">${a.kills} kills</div></div>
      <div class="stat"><div class="k">Avg ACS</div><div class="v">${a.avgAcs}</div><div class="d">combat score</div></div>
      <div class="stat"><div class="k">Headshot</div><div class="v">${a.avgHs}%</div><div class="d">average</div></div>
    </div>
    <div class="card">
      <div class="card-head"><h2>Performance by map</h2></div>
      <div class="rows">${maps.length ? maps.map(([map, x]) => {
        const wr = pct(x.wins, x.games);
        return `<div class="row row-simple">
          <span class="rtag ${wr >= 50 ? 'w' : 'l'}">${wr}%</span>
          <span class="cell-map"><span><div class="n">${esc(map)}</div><div class="m">${plural(x.games, "game")}</div></span></span>
          <span class="num">${Math.round(x.acs / x.games)}</span>
          <span class="num mut">${x.wins}W</span>
          <span class="num mut">${x.games - x.wins}L</span>
        </div>`;
      }).join('') : '<div style="padding:16px;color:var(--muted)">No map data for this agent.</div>'}</div>
    </div>
  `);
}

/* ═══════════ MAPS ═══════════ */
function renderMaps() {
  const agg = aggBy('map');
  const deep = (typeof DEEP_INDEX !== 'undefined' && DEEP_INDEX) ? DEEP_INDEX.byMap : null;
  if (!deep && typeof ensureDeep === 'function' && state.page === 'maps') {
    ensureDeep().then(() => { if (state.page === 'maps') renderMaps(); });
  }
  const rows = Object.entries(agg).filter(([name]) => isTacticalMap(name))
    .map(([name, a]) => ({ name, a })).sort((x, y) => y.a.games - x.a.games);

  if (rows.length) {
    const best = rows.slice().sort((x, y) => y.a.wr - x.a.wr)[0];
    const worst = rows.slice().sort((x, y) => x.a.wr - y.a.wr)[0];
    const most = rows[0];
    $('mapSummary').innerHTML = `
      <div class="stat"><div class="k">Best map</div><div class="v" style="font-size:20px">${esc(best.name)}</div><div class="d up">${best.a.wr}% win rate</div></div>
      <div class="stat"><div class="k">Toughest map</div><div class="v" style="font-size:20px">${esc(worst.name)}</div><div class="d down">${worst.a.wr}% win rate</div></div>
      <div class="stat"><div class="k">Most played</div><div class="v" style="font-size:20px">${esc(most.name)}</div><div class="d">${most.a.games} games</div></div>`;
  } else {
    $('mapSummary').innerHTML = '';
  }

  const host = $('mapGrid');
  if (!rows.length) { host.innerHTML = '<div style="padding:30px;color:var(--muted)">No map data yet.</div>'; return; }
  host.innerHTML = rows.map(({ name, a }) => {
    const info = mapOf(name);
    const bg = info && info.s ? `style="background-image:url('${esc(info.s)}')"` : '';
    const dm = deep && deep[name];
    return `<div class="map-card" data-map="${esc(name)}">
      <div class="bgimg" ${bg}></div>
      <div class="wr ${a.wr >= 50 ? 'good' : 'bad'}">${a.wr}%</div>
      <div class="wbar" style="width:${a.wr}%"></div>
      <div class="mi">
        <div class="mt">${esc(name)}</div>
        <div class="mm"><span>${plural(a.games, "game")}</span><span>${a.wins}W ${a.games - a.wins}L</span><span>${a.avgAcs} ACS</span>${dm && dm.atkPlayed ? `<span>A ${Math.round((dm.atkWon / dm.atkPlayed) * 100)}% D ${dm.defPlayed ? Math.round((dm.defWon / dm.defPlayed) * 100) : 0}%</span>` : ''}</div>
      </div>
    </div>`;
  }).join('');

  host.querySelectorAll('[data-map]').forEach((c) => c.addEventListener('click', () => openMapDetail(c.dataset.map)));
}

function openMapDetail(name) {
  const agg = aggBy('map')[name];
  const info = mapOf(name);
  if (!agg) return;
  const games = history().filter((m) => m.map === name);
  const agentAgg = {};
  for (const m of games) {
    const k = m.agent;
    const x = agentAgg[k] = agentAgg[k] || { games: 0, wins: 0 };
    x.games++; if (m.result === 'win') x.wins++;
  }
  const agents = Object.entries(agentAgg).sort((x, y) => y[1].games - x[1].games);
  const chrono = games.slice().reverse();
  const pts = chrono.map((m) => ({
    v: m.acs || 0,
    label: `${m.agent} · ${m.acs} ACS`,
    c: m.result === 'win' ? 'var(--success)' : 'var(--accent)'
  }));

  openDetail(`
    <div class="page-head" style="margin-bottom:16px">
      <div>
        <h1>${esc(name)}</h1>
        <p>${agg.games} games · ${agg.wins}W ${agg.games - agg.wins}L</p>
      </div>
      <div style="font-family:var(--display);font-size:34px;font-weight:700;color:${agg.wr >= 50 ? 'var(--success)' : 'var(--accent)'}">${agg.wr}%</div>
    </div>
    <div class="grid g-4" style="margin-bottom:14px">
      <div class="stat accent"><div class="k">Win rate</div><div class="v">${agg.wr}%</div><div class="d">${agg.wins} wins</div></div>
      <div class="stat"><div class="k">Avg ACS</div><div class="v">${agg.avgAcs}</div><div class="d">on this map</div></div>
      <div class="stat"><div class="k">K/D</div><div class="v">${fx(agg.kd)}</div><div class="d">${agg.kills} kills</div></div>
      <div class="stat"><div class="k">Headshot</div><div class="v">${agg.avgHs}%</div><div class="d">average</div></div>
    </div>
    <div class="card" style="margin-bottom:14px">
      <div class="card-head"><h2>ACS on ${esc(name)}</h2></div>
      <div class="chart" id="mapChartWrap"><svg id="mapChart"></svg><div class="tip" id="mapTip"></div></div>
    </div>
    <div class="grid g-2">
      <div class="card">
        <div class="card-head"><h2>Best agents here</h2></div>
        <div class="rows">${agents.length ? agents.map(([agent, x]) => `
          <div class="row row-simple">
            <span class="rtag ${pct(x.wins, x.games) >= 50 ? 'w' : 'l'}">${pct(x.wins, x.games)}%</span>
            <span class="cell-map"><span><div class="n">${esc(agent)}</div><div class="m">${plural(x.games, "game")}</div></span></span>
            <span class="num mut">${x.wins}W</span>
            <span class="num mut">${x.games - x.wins}L</span>
            <span></span>
          </div>`).join('') : '<div style="padding:14px;color:var(--muted)">No agent data.</div>'}</div>
      </div>
      <div class="card">
        <div class="card-head"><h2>Recent games here</h2></div>
        <div class="rows">${games.slice(0, 6).map(matchRowHTML).join('') || '<div style="padding:14px;color:var(--muted)">No games.</div>'}</div>
      </div>
    </div>
  `);
  lineChart($('mapChart'), $('mapTip'), pts, { id: 'map', color: 'var(--primary)' });
  bindMatchRows($('detailBody'));
}

/* ═══════════ PERFORMANCE ═══════════ */
function renderPerformance() {
  const h = history();
  if (!h.length) {
    $('perfLabel').textContent = 'No data';
    $('perfDesc').textContent = 'Play a few games to unlock analysis.';
    return;
  }
  const games = h.length;
  const wins = h.filter((m) => m.result === 'win').length;
  const acsList = h.map((m) => m.acs || 0);
  const meanAcs = acsList.reduce((a, b) => a + b, 0) / games;
  const sd = Math.sqrt(acsList.reduce((a, b) => a + (b - meanAcs) ** 2, 0) / games);
  const hsAvg = h.reduce((a, m) => a + (m.hs || 0), 0) / games;
  const kdAvg = h.reduce((a, m) => a + (m.kills || 0) / Math.max(1, m.deaths || 1), 0) / games;

  const consistency = clamp(Math.round(100 - (sd / Math.max(1, meanAcs)) * 120), 0, 100);
  const winRate = pct(wins, games);
  const perfScore = Math.round(
    clamp(winRate, 0, 100) * 0.4 +
    clamp((meanAcs / 300) * 100, 0, 100) * 0.35 +
    consistency * 0.25
  );

  ring($('perfRing'), perfScore, 'var(--accent)', perfScore, 'score');
  $('perfLabel').textContent = perfScore >= 75 ? 'Strong form' : perfScore >= 55 ? 'Solid' : 'Needs work';
  $('perfDesc').textContent = `Based on ${games} tracked games: ${winRate}% win rate, ${Math.round(meanAcs)} average ACS.`;
  $('perfCons').textContent = `${consistency}/100`;
  $('perfConsBar').style.width = `${consistency}%`;

  const metrics = [
    ['Win rate', winRate, `${wins}/${games}`, winRate >= 50],
    ['Avg ACS', Math.round((meanAcs / 300) * 100), Math.round(meanAcs), meanAcs >= 200],
    ['K/D', Math.round((kdAvg / 1.5) * 100), fx(kdAvg), kdAvg >= 1],
    ['Headshot %', Math.round((hsAvg / 40) * 100), `${Math.round(hsAvg)}%`, hsAvg >= 20],
    ['Consistency', consistency, `${consistency}/100`, consistency >= 60]
  ];
  $('perfMetrics').innerHTML = metrics.map(([label, barPct, val, good]) => `
    <div class="metric-row"><span>${label}</span>
      <span class="track"><i class="${good ? 'good' : ''}" style="width:${clamp(barPct, 2, 100)}%"></i></span>
      <span class="v">${esc(val)}</span></div>`).join('');

  /* strengths / weaknesses — derived only from real numbers */
  const strengths = [];
  const weaknesses = [];
  if (winRate >= 55) strengths.push(['Win rate', `You win ${winRate}% of tracked games.`, 'good']);
  if (winRate < 45) weaknesses.push(['Win rate', `Only ${winRate}% of games won across ${games} matches.`, 'warn']);
  if (hsAvg >= 25) strengths.push(['Aim', `Headshot rate averages ${Math.round(hsAvg)}%.`, 'good']);
  if (hsAvg < 15) weaknesses.push(['Aim', `Headshot rate is ${Math.round(hsAvg)}%, below the 20% mark.`, 'warn']);
  if (kdAvg >= 1.15) strengths.push(['Trading', `K/D of ${fx(kdAvg)} means you win more duels than you lose.`, 'good']);
  if (kdAvg < 0.9) weaknesses.push(['Trading', `K/D of ${fx(kdAvg)} — you are losing more duels than you win.`, 'warn']);
  if (consistency >= 65) strengths.push(['Consistency', `ACS varies by only ±${Math.round(sd)} around ${Math.round(meanAcs)}.`, 'good']);
  if (consistency < 40) weaknesses.push(['Consistency', `ACS swings ±${Math.round(sd)}. Performance is volatile game to game.`, 'warn']);

  const mapAgg = aggBy('map');
  const bestMap = Object.entries(mapAgg).filter(([, a]) => a.games >= 2).sort((a, b) => b[1].wr - a[1].wr)[0];
  const worstMap = Object.entries(mapAgg).filter(([, a]) => a.games >= 2).sort((a, b) => a[1].wr - b[1].wr)[0];
  if (bestMap) strengths.push(['Map', `Best map is ${bestMap[0]} at ${bestMap[1].wr}% over ${bestMap[1].games} games.`, 'good']);
  if (worstMap && worstMap[0] !== (bestMap || [])[0]) weaknesses.push(['Map', `${worstMap[0]} sits at ${worstMap[1].wr}% across ${worstMap[1].games} games.`, 'warn']);

  if (!strengths.length) strengths.push(['Baseline', 'Not enough games yet to identify a clear strength.', '']);
  if (!weaknesses.length) weaknesses.push(['Baseline', 'No clear weakness in the current sample. Keep playing.', '']);

  const insight = ([title, body, tone]) => `<div class="insight ${tone === 'good' ? 'good' : tone === 'warn' ? 'warn' : ''}">
    <span class="ico">${tone === 'good' ? '+' : tone === 'warn' ? '!' : '·'}</span>
    <div><h4>${esc(title)}</h4><p>${esc(body)}</p>
    <div class="src">Measured from your match data</div></div></div>`;

  $('perfStrengths').innerHTML = strengths.slice(0, 4).map(insight).join('');
  $('perfWeak').innerHTML = weaknesses.slice(0, 4).map(insight).join('');

  const chrono = h.slice().reverse();
  lineChart($('acsChart'), $('acsTip'), chrono.map((m) => ({
    v: m.acs || 0, label: `${m.map} · ${m.acs} ACS`,
    c: m.result === 'win' ? 'var(--success)' : 'var(--accent)'
  })), { id: 'acs', color: 'var(--ice)' });
  $('acsSub').textContent = `average ${Math.round(meanAcs)}`;

  const days = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  const byDay = days.map(() => ({ g: 0, w: 0 }));
  for (const m of h) {
    const d = new Date(m.date);
    if (Number.isNaN(d.getTime())) continue;
    const b = byDay[d.getDay()];
    b.g++; if (m.result === 'win') b.w++;
  }
  $('dayBars').innerHTML = days.map((d, i) => {
    const b = byDay[i];
    const wr = pct(b.w, b.g);
    return `<div class="metric-row" style="grid-template-columns:44px 1fr 52px">
      <span>${d}</span>
      <span class="track"><i class="${wr < 50 ? '' : 'good'}" style="width:${b.g ? Math.max(3, wr) : 0}%"></i></span>
      <span class="v">${b.g ? `${wr}%` : '—'}</span></div>`;
  }).join('');

  /* goals */
  const goals = [
    ['Win 3 games in a row', longestStreak(h) >= 3],
    ['Reach 25%+ headshot rate', hsAvg >= 25],
    ['Hold a 1.0 K/D', kdAvg >= 1],
    ['Play 20 tracked games', games >= 20]
  ];
  $('goalBadge').textContent = `${goals.filter((g) => g[1]).length}/${goals.length}`;
  $('goals').innerHTML = goals.map(([label, done]) => `
    <div style="display:flex;align-items:center;gap:10px;font-size:12px">
      <span style="width:18px;height:18px;border-radius:5px;display:grid;place-items:center;flex:none;
        background:${done ? 'var(--success-dim)' : 'var(--bg-2)'};border:1px solid ${done ? 'rgba(49,196,141,.4)' : 'var(--line)'};
        color:${done ? 'var(--success)' : 'var(--muted)'};font-size:10px">${done ? '✓' : ''}</span>
      <span style="color:${done ? 'var(--text)' : 'var(--text-2)'}">${esc(label)}</span>
    </div>`).join('');

  if (typeof renderDeepPanels === 'function') renderDeepPanels();
}

function longestStreak(list) {
  let best = 0, cur = 0;
  for (const m of list) {
    if (m.result === 'win') { cur++; best = Math.max(best, cur); } else cur = 0;
  }
  return best;
}

/* ═══════════ LEADERBOARDS (sample) ═══════════ */
const SAMPLE_NAMES = ['AceInTheHole','Nightfall','ZeroDay','VandalKing','SpikeRush','ClutchGod','PhantomMain','RadiantRun','SmokeScreen','OneTapOnly','FlickMaster','SplitPush'];

function renderLeaderboards() {
  const p = state.profile || {};
  const myRr = ((p.rank && p.rank.tier) || 0) * 100 + ((p.rank && p.rank.rr) || 0);
  const rows = SAMPLE_NAMES.map((name, i) => {
    const seed = (name.length * 37 + i * 53) % 100;
    const tier = clamp(24 - Math.floor(seed / 12), 15, 27);
    const rr = 20 + (seed % 80);
    const wr = 48 + (seed % 18);
    const acs = 200 + (seed % 140);
    return { name, tier, rr, wr, acs, sort: tier * 100 + rr };
  }).sort((a, b) => b.sort - a.sort);

  const metric = $('lbMetric').value;
  const sorted = rows.slice().sort((a, b) => (metric === 'wr' ? b.wr - a.wr : metric === 'acs' ? b.acs - a.acs : b.sort - a.sort));

  $('lbRows').innerHTML = sorted.map((r, i) => {
    const t = tierOf(r.tier);
    const isMe = false;
    return `<div class="lb-row ${isMe ? 'me' : ''}">
      <span class="lb-pos ${i < 3 ? 'top' : ''}">${i + 1}</span>
      <span class="avatar" style="width:26px;height:26px;font-size:10px">${esc(r.name.charAt(0))}</span>
      <span class="lb-name"><span class="n">${esc(r.name)}</span></span>
      <span class="lb-rank">${t.small ? `<img src="${esc(t.small)}" style="width:17px;height:17px" alt="">` : ''}<span>${esc(t.name)}</span></span>
      <span class="num">${r.rr}</span>
      <span class="num mut">${r.wr}%</span>
      <span class="num mut">${r.acs}</span>
    </div>`;
  }).join('');

  const tier = tierOf((p.rank && p.rank.tier) || 0);
  $('lbYou').innerHTML = `<div class="lb-row me">
    <span class="lb-pos">—</span>
    <span class="avatar" style="width:26px;height:26px;font-size:10px">${esc((p.name || 'Y').charAt(0))}</span>
    <span class="lb-name"><span class="n">${esc(p.name ? `${p.name}#${p.tag}` : 'You')}</span></span>
    <span style="display:flex;align-items:center;gap:6px">${tier.small ? `<img src="${esc(tier.small)}" style="width:17px;height:17px" alt="">` : ''}<span style="font-size:11px;color:var(--text-2)">${esc(tier.name)}</span></span>
    <span class="num">${(p.rank && p.rank.rr) || 0}</span>
    <span class="num mut">${(p.stats && p.stats.winRate) || 0}%</span>
    <span class="num mut">${(p.stats && p.stats.acs) || 0}</span>
  </div>
  <div style="padding:10px 8px;font-size:11px;color:var(--muted);border-top:1px solid var(--line)">
    A public ladder needs Riot's esports/leaderboard APIs. This table uses clearly-labelled sample data; your own row is real.
  </div>`;
}

/* ═══════════ SOCIAL ═══════════ */
function renderSocial() {
  const p = state.profile || {};
  const r = p.rank || {};
  const s = p.stats || {};
  const tier = tierOf(r.tier);
  const h = history();
  const favAgents = Object.entries(aggBy('agent')).sort((a, b) => b[1].games - a[1].games).slice(0, 3);

  $('socialProfile').innerHTML = `
    <div style="display:flex;gap:14px;align-items:center;margin-bottom:16px">
      <span class="avatar" style="width:56px;height:56px;font-size:20px">${esc((p.name || 'Y').charAt(0))}</span>
      <div style="min-width:0">
        <div style="font-family:var(--display);font-size:19px;font-weight:600">${esc(p.name ? `${p.name}#${p.tag}` : 'Your profile')}</div>
        <div style="display:flex;align-items:center;gap:7px;margin-top:2px">
          ${tier.small ? `<img src="${esc(tier.small)}" style="width:16px;height:16px" alt="">` : ''}
          <span style="font-size:11.5px;color:var(--text-2)">${esc(tier.name)} · ${r.rr || 0} RR</span>
        </div>
      </div>
    </div>
    <div class="grid g-2" style="gap:10px">
      <div class="stat" style="padding:10px 12px"><div class="k">Games</div><div class="v" style="font-size:19px">${s.games || 0}</div></div>
      <div class="stat" style="padding:10px 12px"><div class="k">Win rate</div><div class="v" style="font-size:19px">${s.games ? `${s.winRate}%` : '—'}</div></div>
      <div class="stat" style="padding:10px 12px"><div class="k">K/D</div><div class="v" style="font-size:19px">${s.games ? fx(s.kd) : '—'}</div></div>
      <div class="stat" style="padding:10px 12px"><div class="k">ACS</div><div class="v" style="font-size:19px">${s.games ? s.acs : '—'}</div></div>
    </div>
    <div style="margin-top:14px">
      <div style="font-family:var(--display);font-size:10px;letter-spacing:.16em;text-transform:uppercase;color:var(--muted);margin-bottom:8px">Favourite agents</div>
      <div style="display:flex;gap:8px;flex-wrap:wrap">${favAgents.length ? favAgents.map(([name, a]) => {
        const info = agentOf(name);
        return `<span class="chip">${info && info.i ? `<img src="${esc(info.i)}" style="width:14px;height:14px;object-fit:contain" alt="">` : ''}${esc(name)} · ${a.games}</span>`;
      }).join('') : '<span style="font-size:11px;color:var(--muted)">No games yet</span>'}</div>
    </div>`;

  /* achievements computed from real data */
  const hsAvg = h.length ? h.reduce((a, m) => a + (m.hs || 0), 0) / h.length : 0;
  const streak = longestStreak(h);
  const agentCounts = aggBy('agent');
  const specialist = Object.values(agentCounts).some((a) => a.games >= 8);
  const rrGain = h.reduce((a, m) => a + (m.rrChange || 0), 0);
  const bigGame = h.some((m) => (m.acs || 0) >= 300);

  const ach = [
    ['Clutch Master', 'Score 300+ ACS in a game', bigGame],
    ['Sharpshooter', 'Hold 25%+ headshot average', hsAvg >= 25],
    ['Rank Climber', 'Net positive RR', rrGain > 0],
    ['On Fire', 'Win 3 games in a row', streak >= 3],
    ['Agent Specialist', 'Play 8+ games on one agent', specialist],
    ['Dedicated', 'Track 20 games', h.length >= 20]
  ];
  $('achievements').innerHTML = ach.map(([name, desc, done]) => `
    <div class="ach ${done ? '' : 'locked'}">
      <span class="ico">${done ? '★' : '☆'}</span>
      <div><b>${esc(name)}</b><span>${esc(desc)}</span></div>
    </div>`).join('');

  const friends = [
    ['Nova', 'Diamond 2', 'var(--blue)'], ['Kira', 'Ascendant 1', 'var(--success)'],
    ['Rex', 'Platinum 3', 'var(--warning)'], ['Moon', 'Diamond 3', 'var(--accent)'],
    ['Vex', 'Immortal 1', 'var(--accent)'], ['Ash', 'Gold 3', 'var(--text-2)']
  ];
  $('friends').innerHTML = friends.map(([n, rank, color]) => `
    <div class="friend-card">
      <span class="avatar" style="width:34px;height:34px;font-size:12px">${esc(n.charAt(0))}</span>
      <div class="info"><b>${esc(n)}</b><span>${esc(rank)}</span></div>
      <span class="badge" style="color:${color};border-color:${color}44">${esc(rank.split(' ')[0])}</span>
    </div>`).join('') +
    '<div style="grid-column:1/-1;font-size:10.5px;color:var(--muted);padding:4px">Sample friends — add real friends once Riot account linking is available.</div>';

  if (typeof renderAccounts === 'function') renderAccounts();
  if (typeof renderInvite === 'function') renderInvite();
}

/* ═══════════ SETTINGS ═══════════ */
function applyPerformanceMode() {
  const on = !!(state.settings && state.settings.performanceMode);
  document.body.classList.toggle('perf', on);
  const line = $('perfState');
  if (line) {
    line.textContent = on
      ? 'On — animations, blur and hover motion are off for performance.'
      : 'Off — smooth rounded UI with animations. Turn on to disable motion, blur and hover effects.';
  }
}

function syncSettings() {
  const s = state.settings || {};
  const op = Math.round((s.overlayOpacity || 0.94) * 100);
  $('setOpacity').value = op;
  $('opacityVal').textContent = `${op}%`;
  $('setClickThrough').checked = s.overlayClickThrough !== false;
  $('setAutoOverlay').checked = !!s.autoStartOverlay;
  $('setTray').checked = s.minimizeToTray !== false;
  $('setDiscordPresence').checked = s.discordPresence !== false;
  const perfBox = $('setPerfMode');
  if (perfBox) perfBox.checked = !!s.performanceMode;
  applyPerformanceMode();
  $('setRegion').value = s.region || 'na';
  $('regionSelect').value = s.region || 'na';
  const c = s.overlayColumns || {};
  $('colRank').checked = c.rank !== false;
  $('colLevel').checked = c.level !== false;
  $('colWinRate').checked = c.winRate !== false;
  $('colForm').checked = c.form !== false;
  $('setAutoPostMatch').checked = s.autoPostMatch !== false;
  $('btnStream').textContent = state.streamOpen ? 'Hide stream overlay' : 'Show stream overlay';
  $('btnOverlayToggle').textContent = state.overlayOpen ? 'Close overlay' : 'Open overlay';
  if (typeof applyAppearance === 'function') applyAppearance();
}

async function saveSettings(patch) {
  try { state.settings = await bridge.setSettings(patch); } catch { Object.assign(state.settings, patch); }
  syncSettings();
}
$('setOpacity').addEventListener('input', (e) => {
  $('opacityVal').textContent = `${e.target.value}%`;
  saveSettings({ overlayOpacity: Number(e.target.value) / 100 });
});
$('setClickThrough').addEventListener('change', (e) => saveSettings({ overlayClickThrough: e.target.checked }));
$('setAutoOverlay').addEventListener('change', (e) => saveSettings({ autoStartOverlay: e.target.checked }));
$('setTray').addEventListener('change', (e) => saveSettings({ minimizeToTray: e.target.checked }));
$('setPerfMode').addEventListener('change', async (e) => {
  const on = e.target.checked;
  await saveSettings({ performanceMode: on });
  toast(on ? 'Performance mode on — animations and blur are off.' : 'Performance mode off — smooth motion is back.', true);
});
$('setDiscordPresence').addEventListener('change', async (e) => {
  const on = e.target.checked;
  await saveSettings({ discordPresence: on });
  const line = $('presenceState');
  try {
    if (on) {
      await bridge.setPresence(state.page);
      if (line) line.textContent = 'Shows the page you are on as a Discord activity.';
    } else {
      await bridge.clearPresence();
      if (line) line.textContent = 'Rich Presence is off.';
    }
  } catch {
    if (line) line.textContent = on ? 'Discord is not running.' : 'Rich Presence is off.';
  }
});
$('setAutoPostMatch').addEventListener('change', (e) => saveSettings({ autoPostMatch: e.target.checked }));
$('btnStream').addEventListener('click', async () => {
  try {
    if (state.streamOpen) { await bridge.stopStream(); state.streamOpen = false; toast('Stream overlay hidden.'); }
    else { await bridge.startStream(); state.streamOpen = true; toast('Stream overlay shown — capture it with OBS Window Capture.', true); }
  } catch { toast('Stream overlay unavailable.'); }
  syncSettings();
});
$('setRegion').addEventListener('change', (e) => saveSettings({ region: e.target.value }));
$('regionSelect').addEventListener('change', (e) => saveSettings({ region: e.target.value }));
['colRank', 'colLevel', 'colWinRate', 'colForm'].forEach((id) => $(id).addEventListener('change', () => saveSettings({
  overlayColumns: { rank: $('colRank').checked, level: $('colLevel').checked, winRate: $('colWinRate').checked, form: $('colForm').checked }
})));
$('btnOverlayToggle').addEventListener('click', async () => {
  try {
    if (state.overlayOpen) { await bridge.stopOverlay(); state.overlayOpen = false; toast('Overlay closed.'); }
    else { await bridge.startOverlay(); state.overlayOpen = true; toast('Overlay open — Ctrl+Shift+O toggles it.', true); }
  } catch { toast('Overlay unavailable.'); }
  syncSettings();
});

/* ═══════════ LOG ═══════════ */
function renderLog() {
  const host = $('logRows');
  if (!state.log.length) { host.innerHTML = '<div style="padding:18px;color:var(--muted);font-size:11.5px">Nothing logged yet.</div>'; return; }
  host.innerHTML = state.log.slice(0, 60).map((m) => `
    <div class="row row-simple" style="grid-template-columns:62px 30px 1fr 58px 26px;cursor:default">
      <span style="font-size:10px;color:var(--muted)">${esc(String(m.date || '').slice(0, 10))}</span>
      <span class="rtag ${m.result === 'win' ? 'w' : 'l'}">${m.result === 'win' ? 'W' : 'L'}</span>
      <span style="font-size:11.5px"><b>${esc(m.map)}</b> · ${esc(m.agent)}</span>
      <span class="score" style="font-size:12px">${esc(m.score || '—')}</span>
      <button data-del="${esc(m.id)}" style="color:var(--muted);font-size:15px" title="Delete">×</button>
    </div>`).join('');
  host.querySelectorAll('[data-del]').forEach((b) => b.addEventListener('click', async () => {
    await bridge.deleteMatch(b.dataset.del);
    await loadLog();
    toast('Match removed.');
  }));
}

$('logForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  await bridge.addMatch({
    id: `manual-${Date.now()}`,
    date: $('fDate').value || new Date().toISOString().slice(0, 10),
    map: $('fMap').value || 'Unknown',
    agent: $('fAgent').value || 'Unknown',
    result: $('fResult').value,
    score: $('fScore').value,
    kills: Number($('fKills').value) || 0,
    deaths: Number($('fDeaths').value) || 0,
    assists: Number($('fAssists').value) || 0,
    acs: Number($('fAcs').value) || 0,
    hs: 0, mode: 'manual', notes: $('fNotes').value, source: 'manual'
  });
  $('fScore').value = ''; $('fNotes').value = '';
  await loadLog();
  toast('Match saved.', true);
});

$('btnImport').addEventListener('click', async () => {
  try {
    const hist = await bridge.getHistory(20);
    if (!hist.length) { toast('No games found in the client.'); return; }
    for (const m of hist) await bridge.addMatch({ ...m, id: `local-${m.id}`, source: 'local' });
    await loadLog();
    toast(`Imported ${hist.length} games.`, true);
  } catch (e) { toast(String(e.message || e)); }
});
$('btnCsv').addEventListener('click', async () => {
  try { const ok = await bridge.exportCSV(); toast(ok ? 'CSV exported.' : 'Nothing to export.', ok); }
  catch { toast('Export failed.'); }
});

/* ═══════════ FILTERS ═══════════ */
$('matchQueue').addEventListener('click', (e) => {
  const b = e.target.closest('button'); if (!b) return;
  $('matchQueue').querySelectorAll('button').forEach((x) => x.classList.toggle('active', x === b));
  state.matchQueue = b.dataset.q; renderMatches();
});
$('matchSort').addEventListener('change', (e) => { state.matchSort = e.target.value; renderMatches(); });
$('matchMapFilter').addEventListener('change', (e) => { state.matchMap = e.target.value; renderMatches(); });
$('matchAgentFilter').addEventListener('change', (e) => { state.matchAgent = e.target.value; renderMatches(); });
$('matchResultFilter').addEventListener('change', (e) => { state.matchResult = e.target.value; renderMatches(); });

$('roleFilter').addEventListener('click', (e) => {
  const b = e.target.closest('button'); if (!b) return;
  $('roleFilter').querySelectorAll('button').forEach((x) => x.classList.toggle('active', x === b));
  state.role = b.dataset.role; renderAgents();
});
$('agentSort').addEventListener('change', (e) => { state.agentSort = e.target.value; renderAgents(); });
$('lbMetric').addEventListener('change', renderLeaderboards);
$('lbScope').addEventListener('change', renderLeaderboards);

/* ═══════════ SEARCH + NOTIFICATIONS ═══════════ */
let palItems = [];
let palIndex = 0;

function openPalette(prefill) {
  $('palette').classList.remove('hidden');
  const input = $('paletteInput');
  input.value = prefill || '';
  input.focus();
  buildPalette(input.value);
}
function closePalette() { $('palette').classList.add('hidden'); }

$('globalSearch').addEventListener('focus', () => openPalette($('globalSearch').value));
$('globalSearch').addEventListener('input', (e) => { openPalette(e.target.value); });
$('paletteBg').addEventListener('click', closePalette);

function buildPalette(q) {
  const term = String(q || '').trim().toLowerCase();
  const pages = Object.entries(PAGES).map(([k, label]) => ({ type: 'page', key: k, label: `Go to ${label}`, icon: null }));
  const matches = allMatches().map((m) => ({ type: 'match', key: m.id, label: `${m.map} · ${m.agent} · ${m.score || ''}`, icon: (mapOf(m.map) || {}).l }));
  const agents = Object.entries(aggBy('agent')).map(([n, a]) => ({ type: 'agent', key: n, label: `${n} · ${a.games} games`, icon: (agentOf(n) || {}).i }));
  const maps = Object.entries(aggBy('map')).map(([n, a]) => ({ type: 'map', key: n, label: `${n} · ${a.games} games`, icon: (mapOf(n) || {}).l }));

  palItems = [...pages, ...matches, ...agents, ...maps]
    .filter((i) => !term || i.label.toLowerCase().includes(term)).slice(0, 14);
  palIndex = 0;
  drawPalette();
}

function drawPalette() {
  const host = $('paletteResults');
  if (!palItems.length) { host.innerHTML = '<div style="padding:18px;color:var(--muted);font-size:12px">No results.</div>'; return; }
  host.innerHTML = palItems.map((it, i) => `
    <div class="pal-item" data-i="${i}" style="display:flex;align-items:center;gap:10px;padding:9px 12px;border-radius:6px;font-size:12px;cursor:pointer;color:${i === palIndex ? 'var(--text)' : 'var(--text-2)'};background:${i === palIndex ? 'var(--card-2)' : 'transparent'}">
      ${it.icon ? `<img src="${esc(it.icon)}" style="width:18px;height:18px;object-fit:cover;border-radius:3px" alt="">` : '<span style="width:18px"></span>'}
      <span style="flex:1">${esc(it.label)}</span>
      <span style="font-family:var(--display);font-size:9px;letter-spacing:.1em;color:var(--muted)">${it.type.toUpperCase()}</span>
    </div>`).join('');
  host.querySelectorAll('.pal-item').forEach((el) => el.addEventListener('click', () => runPalette(Number(el.dataset.i))));
}

function runPalette(i) {
  const it = palItems[i];
  if (!it) return;
  closePalette();
  $('globalSearch').value = '';
  if (it.type === 'page') go(it.key);
  else if (it.type === 'match') { go('matches'); openMatchDetail(it.key); }
  else if (it.type === 'agent') { go('agents'); openAgentDetail(it.key); }
  else if (it.type === 'map') { go('maps'); openMapDetail(it.key); }
}

$('paletteInput').addEventListener('input', (e) => buildPalette(e.target.value));
$('paletteInput').addEventListener('keydown', (e) => {
  if (e.key === 'ArrowDown') { e.preventDefault(); palIndex = Math.min(palItems.length - 1, palIndex + 1); drawPalette(); }
  else if (e.key === 'ArrowUp') { e.preventDefault(); palIndex = Math.max(0, palIndex - 1); drawPalette(); }
  else if (e.key === 'Enter') { e.preventDefault(); runPalette(palIndex); }
  else if (e.key === 'Escape') closePalette();
});

document.addEventListener('keydown', (e) => {
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); openPalette(''); }
  if (e.ctrlKey && /^[1-8]$/.test(e.key)) {
    const order = ['home', 'matches', 'agents', 'maps', 'performance', 'leaderboards', 'social', 'settings'];
    const p = order[Number(e.key) - 1];
    if (p) { e.preventDefault(); go(p); }
  }
  if (e.key === 'Escape') { closePalette(); closeNotifs(); }
});

const SPECTRE_CHANGELOG = [
  {
    id: 'next',
    version: 'Next',
    date: 'Dec 18, 2026',
    title: 'Appearance, window controls & Discord Connect',
    entries: [
      'New ABA-inspired look: dark green glass panels, Bricolage + Geist type and glowing tiles.',
      'Five themes (ABA, Spectre, Frost, Ember, Nebula) and four layouts (Dock, Icon rail, Top dock, Compact) in Settings > Appearance.',
      'Window controls: minimize, maximize / restore and close in the top-right corner.',
      'Social > Accounts: Connect Discord now runs real Discord OAuth and verifies your Nyllism server roles.',
      'New Discord server button in the top bar and on the Game Hub.',
      'New changelog menu behind the notification bell (this panel).',
      'Fixed external links with query parameters opening the wrong page.'
    ]
  },
  {
    id: '1.1.1',
    version: '1.1.1',
    date: 'Dec 17, 2026',
    title: 'Smooth UI + Performance mode',
    entries: [
      'Rounded, smooth interface with page, card and modal animations by default.',
      'Performance mode in Settings > Application turns off animations, blur, shadows and hover motion.',
      'Performance mode also applies to the in-game overlay.',
      'Fluid buttons, focus rings and staggered card entrances.'
    ]
  },
  {
    id: '1.1.0',
    version: '1.1.0',
    date: 'Dec 17, 2026',
    title: 'Multi-game hub',
    entries: [
      'Game Hub with Valorant, Overwatch 2, Fortnite, Rainbow Six Siege, Counter-Strike 2, Dota 2 and League of Legends.',
      'Auto-connect detects the game you launch and switches to it, or pick a game yourself.',
      'Game connections for Fortnite, Arenyze R6 and Steam Web API keys in Settings.',
      'Discord Rich Presence now reports the page and game you are tracking.',
      'Restored the match history page and recent matches on the dashboard.'
    ]
  },
  {
    id: '1.0.0',
    version: '1.0.0',
    date: 'Dec 13, 2026',
    title: 'First release',
    entries: [
      'Valorant tracker fed by the local Riot Client: dashboard, match history and tabbed match reports.',
      'Live match table with per-player last-5 stats, matchup bar and party tags.',
      'Career, store, loadout, friends, nine skills and SPECTRE Score.',
      'Crosshair Lab, lineup library and reference database.',
      'Agent-select overlay, post-match card, OBS stream overlay and Discord Rich Presence.'
    ]
  }
];
const SPECTRE_DISCORD_URL = 'https://discord.gg/nyllism';

function buildNotifications() {
  const latest = SPECTRE_CHANGELOG[0] && SPECTRE_CHANGELOG[0].id;
  const seen = state.settings && state.settings.changelogSeen;
  const dot = $('bellDot');
  if (dot) dot.hidden = !latest || seen === latest;
}

function renderChangelog() {
  const host = $('notifList');
  if (!host) return;
  host.innerHTML = SPECTRE_CHANGELOG.map((entry, idx) => `
    <section class="cl-entry${idx === 0 ? ' is-latest' : ''}">
      <div class="cl-head">
        <span class="cl-badge">${esc(entry.version)}</span>
        <span class="cl-date">${esc(entry.date)}</span>
      </div>
      <h3 class="cl-title">${esc(entry.title)}</h3>
      <ul class="cl-list">${entry.entries.map((line) => `<li>${esc(line)}</li>`).join('')}</ul>
    </section>`).join('');
}

function openNotifs() {
  const panel = $('notifPanel');
  const bg = $('notifBg');
  if (!panel) return;
  if (!panel.classList.contains('hidden')) { closeNotifs(); return; }
  renderChangelog();
  if (bg) bg.classList.remove('hidden');
  panel.classList.remove('hidden');
  const list = $('notifList');
  if (list) list.scrollTop = 0;
  const latest = SPECTRE_CHANGELOG[0] && SPECTRE_CHANGELOG[0].id;
  if (latest && (!state.settings || state.settings.changelogSeen !== latest)) {
    state.settings = state.settings || {};
    state.settings.changelogSeen = latest;
    const dot = $('bellDot');
    if (dot) dot.hidden = true;
    if (typeof saveSettings === 'function') saveSettings({ changelogSeen: latest }).catch(() => {});
  }
}

function closeNotifs() {
  const panel = $('notifPanel');
  const bg = $('notifBg');
  if (panel) panel.classList.add('hidden');
  if (bg) bg.classList.add('hidden');
}

$('btnBell').addEventListener('click', openNotifs);
$('notifBg').addEventListener('click', closeNotifs);
const notifCloseBtn = $('notifClose');
if (notifCloseBtn) notifCloseBtn.addEventListener('click', closeNotifs);
const notifDiscordBtn = $('notifDiscord');
if (notifDiscordBtn) {
  notifDiscordBtn.addEventListener('click', () => bridge.openExternal(SPECTRE_DISCORD_URL).catch(() => {}));
}
const topDiscordBtn = $('btnDiscordServer');
if (topDiscordBtn) {
  topDiscordBtn.addEventListener('click', () => bridge.openExternal(SPECTRE_DISCORD_URL).catch(() => {}));
}
$('btnProfile').addEventListener('click', () => go('social'));


/* ═══════════ SHARE CARD ═══════════ */$('btnHeroShare').addEventListener('click', async () => {
  const p = state.profile;
  if (!p) { toast('No profile to share yet.'); return; }
  const t = tierOf((p.rank || {}).tier);
  const s = p.stats || {};
  const text = `${p.name || 'Player'}#${p.tag || ''} — ${t.name}, ${(p.rank || {}).rr || 0} RR · ${s.winRate || 0}% WR · ${s.acs || 0} ACS (${s.games || 0} games)`;
  const ok = typeof copyText === 'function' ? await copyText(text) : false;
  toast(ok ? 'Stat line copied to clipboard.' : text, ok);
});

/* ═══════════ DATA LOAD ═══════════ */
async function loadProfile(announce) {
  try {
    const p = await bridge.getProfile();
    state.profile = p;
    renderHome();
    renderMatches();
    renderAgents();
    renderMaps();
    renderPerformance();
    renderLeaderboards();
    renderSocial();
    buildNotifications();
    fillMatchFilters();
    if (p.offline) {
      const when = p.cachedAt
        ? new Date(p.cachedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
        : '';
      $('connDot').className = 'conn-dot off';
      $('connText').textContent = when ? `Offline · last sync ${when}` : 'Client offline';
      $('heroAct').textContent = 'Last sync';
      try { const c = await bridge.getConnection(); state.valorantReady = !!c.connected; } catch { state.valorantReady = false; }
      if (announce) toast('Riot client is not ready - showing your last sync.');
      if (typeof window.__spectreHubRefresh === 'function') { try { window.__spectreHubRefresh(); } catch {} }
      return;
    }
    const conn = await bridge.getConnection();
    state.valorantReady = !!conn.connected;
    $('connDot').className = `conn-dot ${conn.connected ? 'on' : 'off'}`;
    $('connText').textContent = conn.connected ? `Client connected · ${String(conn.region || 'na').toUpperCase()}` : 'Client offline';
    if (announce) toast('Refreshed.', true);
  } catch (e) {
    const msg = String(e.message || e);
    $('rankName').textContent = 'Offline';
    $('heroName').textContent = 'Riot client not ready';
    $('heroLevel').textContent = msg;
    $('heroNext').innerHTML = '<span style="color:var(--muted)">Sign in to the Riot Client (or restart it), then press Refresh.</span>';
    $('connDot').className = 'conn-dot off';
    $('connText').textContent = 'Riot client not ready';
    state.valorantReady = false;
    if (announce) toast(msg);
  }
  if (typeof window.__spectreHubRefresh === 'function') { try { window.__spectreHubRefresh(); } catch {} }
}

async function loadLog() {
  try { state.log = await bridge.getMatches(); } catch { state.log = []; }
  const games = state.log.length;
  renderLog();
  renderMatches(); renderAgents(); renderMaps();
  if (games) renderPerformance();
}

function fillDatalists() {
  $('mapList').innerHTML = Object.values(state.assets.maps).map((m) => `<option value="${esc(m.n)}">`).join('');
  $('agentList').innerHTML = Object.values(state.assets.agents).map((a) => `<option value="${esc(a.n)}">`).join('');
  $('fDate').value = new Date().toISOString().slice(0, 10);
}

/* ═══════════ BOOT ═══════════ */
(async function boot() {
  try { const res = await fetch('assets.json'); if (res.ok) state.assets = await res.json(); } catch {}
  fillDatalists();
  try { state.settings = await bridge.getSettings(); } catch { state.settings = {}; }
  syncSettings();
  if (state.settings.discordPresence === false && bridge.clearPresence) {
    try { bridge.clearPresence().catch(() => {}); } catch {}
  }

  try { if (typeof initGameHub === 'function') await initGameHub(); } catch (err) { console.warn('game hub', err); }

  await loadProfile(false);
  await loadLog();
  renderPerformance();

  /* post-match watcher: when the live match disappears, show the report card */
  let lastLiveId = null;
  async function watchMatchEnd() {
    let live = null;
    try { live = await bridge.getLive(); } catch { live = null; }
    const dot = $('navLiveDot');
    if (dot) dot.classList.toggle('on', !!live);
    if (!state.settings || state.settings.autoPostMatch === false) return;
    if (live && live.matchId) { lastLiveId = live.matchId; return; }
    if (!lastLiveId) return;
    lastLiveId = null;
    const last = await bridge.getLastMatch();
    if (!last) return;
    if (!((last.roundsWon || 0) + (last.roundsLost || 0))) return;
    if (state.settings.lastPostMatchId === last.id) return;
    await saveSettings({ lastPostMatchId: last.id });
    await bridge.showPostMatch(last.id);
  }
  setTimeout(watchMatchEnd, 7000);
  setInterval(watchMatchEnd, 15000);

  /* the post-match card can ask the main window to open the full report */
  try {
    window.__TAURI__.event.listen('open-match', (e) => {
      const id = e.payload;
      if (!id) return;
      go('matches');
      openMatchDetail(id);
    });
  } catch {}

  /* Nyllism universe links */
  [['btnNyllismSite', 'https://nyllism.vercel.app'],
   ['btnNyllismPage', 'https://nyllism.vercel.app/apps/spectre/'],
   ['btnNyllismDiscord', 'https://discord.gg/nyllism']].forEach(([id, url]) => {
    const b = $(id);
    if (b) b.addEventListener('click', () => bridge.openExternal(url));
  });

  const addFriend = $('btnAddFriend');
  if (addFriend) {
    addFriend.addEventListener('click', () => {
      toast('Friends sync through Nyllism — opening the Discord.');
      bridge.openExternal('https://discord.gg/nyllism');
    });
  }

  $('btnRefresh').addEventListener('click', () => loadProfile(true));
  setInterval(() => loadProfile(false), 120000);
})();
