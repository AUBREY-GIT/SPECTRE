'use strict';

/* ═══════════════════════════════════════════════════════════════
   SPECTRE MULTI-GAME
   Game hub, per-game pages, connections and auto-connect.
   Real data only: local clients (Valorant, League) and public
   stats services (OverFast, OpenDota, fortnite-api, Arenyze, Steam).
   ═══════════════════════════════════════════════════════════════ */

const GAME_LIST = [
  {
    id: 'valorant', name: 'Valorant', sub: 'Tactical 5v5 shooter', mono: 'V', accent: '#ff4655',
    desc: 'Live match, career, store, loadout, overlays', source: 'Riot Client · local', page: 'home'
  },
  {
    id: 'overwatch', name: 'Overwatch 2', sub: 'Hero shooter', mono: 'OW', accent: '#f99e1a',
    desc: 'Competitive ranks, hero stats, playtime', source: 'OverFast · public profile', page: 'overwatch'
  },
  {
    id: 'fortnite', name: 'Fortnite', sub: 'Battle royale', mono: 'FN', accent: '#4d8dff',
    desc: 'BR stats, win rate, daily item shop', source: 'fortnite-api.com', page: 'fortnite'
  },
  {
    id: 'r6', name: 'Rainbow Six Siege', sub: '5v5 tactical breach', mono: 'R6', accent: '#f5c518',
    desc: 'Ranked Flex & Solo/Duo, operator stats', source: 'Arenyze R6 API', page: 'r6'
  },
  {
    id: 'cs2', name: 'Counter-Strike 2', sub: 'Tactical FPS', mono: 'CS', accent: '#e8a33d',
    desc: 'K/D, headshot %, accuracy, MVPs', source: 'Steam Web API', page: 'cs2'
  },
  {
    id: 'dota', name: 'Dota 2', sub: 'MOBA · 5v5', mono: 'D2', accent: '#c94a36',
    desc: 'Recent matches, KDA, GPM, rank', source: 'OpenDota', page: 'dota'
  },
  {
    id: 'lol', name: 'League of Legends', sub: 'MOBA · 5v5', mono: 'L', accent: '#0ac8b9',
    desc: 'Local client, ranks, recent matches', source: 'League client · local', page: 'lol'
  }
];
const GAME_BY_ID = {};
GAME_LIST.forEach((g) => { GAME_BY_ID[g.id] = g; });
const GAME_PAGE_IDS = ['overwatch', 'fortnite', 'r6', 'cs2', 'dota', 'lol'];

const HUB = {
  detected: [],
  lastAuto: '',
  timer: null,
  busy: false,
  caches: {},
  shop: null,
  shopAt: 0,
  connectGameId: null
};

/* ── storage helpers ─────────────────────────── */
function gmAccounts() { return (state.settings && state.settings.gameAccounts) || {}; }
function gmAccount(id) { return gmAccounts()[id] || null; }
async function gmSaveAccount(id, data) {
  const next = { ...gmAccounts(), [id]: data };
  await saveSettings({ gameAccounts: next });
}
function gmKeyValue(id) {
  const s = state.settings || {};
  if (id === 'fortnite') return String(s.fortniteApiKey || '').trim();
  if (id === 'r6') return String(s.r6ApiKey || '').trim();
  if (id === 'cs2') return String(s.steamApiKey || '').trim();
  return '';
}
function gmNeedsKey(id) { return id === 'fortnite' || id === 'r6' || id === 'cs2'; }
function gmHasKey(id) { return !gmNeedsKey(id) || !!gmKeyValue(id); }
function gmAutoOn() { return !state.settings || state.settings.autoConnect !== false; }

function gmIsLinked(id) {
  if (id === 'valorant' || id === 'lol') return true;
  const acc = gmAccount(id);
  const hasAcc = !!(acc && (acc.name || acc.playerId || acc.steam || acc.account));
  return hasAcc && (!gmNeedsKey(id) || gmHasKey(id));
}

function gmStatus(id) {
  const running = HUB.detected.includes(id);
  const acc = gmAccount(id);
  if (id === 'valorant') {
    const online = state.profile && !state.profile.offline;
    if (online) return { tone: 'on', label: 'Connected', running };
    if (state.valorantReady) return { tone: 'warn', label: 'Client ready', running };
    return { tone: 'off', label: 'Client offline', running };
  }
  if (id === 'lol') {
    return { tone: running ? 'on' : 'off', label: running ? 'Client detected' : 'Not running', running };
  }
  if (acc && (acc.name || acc.playerId || acc.steam || acc.account)) {
    const nm = acc.name || acc.steam || acc.account || 'Linked';
    return { tone: 'on', label: `Connected · ${nm}`, running };
  }
  if (gmNeedsKey(id) && !gmHasKey(id)) return { tone: 'warn', label: 'Needs API key', running };
  return { tone: 'off', label: 'Not linked', running };
}

/* ── formatting helpers ──────────────────────── */
function gmFmt(n) { return (Number(n) || 0).toLocaleString(); }
function gmFmt1(n) { const v = Number(n); return Number.isFinite(v) ? (Math.round(v * 10) / 10).toFixed(1) : '—'; }
function gmFmt2(n) { const v = Number(n); return Number.isFinite(v) ? (Math.round(v * 100) / 100).toFixed(2) : '—'; }
function gmCap(s) { s = String(s || ''); return s ? s.charAt(0).toUpperCase() + s.slice(1) : ''; }
function gmHours(sec) {
  const s = Number(sec) || 0;
  const h = Math.floor(s / 3600);
  const m = Math.round((s % 3600) / 60);
  return h ? `${h}h ${m}m` : `${m}m`;
}
function gmDuration(sec) {
  const s = Math.max(0, Math.round(Number(sec) || 0));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}
function gmAgo(unix) {
  const n = Number(unix) || 0;
  if (!n) return '—';
  const ms = n > 1e12 ? n : n * 1000;
  const d = Math.max(0, Date.now() - ms) / 1000;
  if (d < 60) return 'just now';
  if (d < 3600) return `${Math.floor(d / 60)}m ago`;
  if (d < 86400) return `${Math.floor(d / 3600)}h ago`;
  if (d < 86400 * 30) return `${Math.floor(d / 86400)}d ago`;
  return new Date(ms).toLocaleDateString();
}
function gmErrText(e) {
  if (!e) return 'Unknown error';
  if (typeof e === 'string') return e;
  return String(e.message || e);
}
function gmKpi(label, value, sub) {
  return `<div class="gp-kpi"><div class="gp-kpi-k">${esc(label)}</div><div class="gp-kpi-v">${esc(value)}</div>${sub ? `<div class="gp-kpi-s">${esc(sub)}</div>` : ''}</div>`;
}

/* ═══════════════════ HUB ═══════════════════ */

function gmCardHTML(g) {
  const st = gmStatus(g.id);
  const running = st.running;
  return `<button class="game-card${running ? ' is-running' : ''}" type="button" data-open-game="${g.id}" style="--g:${g.accent}">
    <span class="gc-glow" aria-hidden="true"></span>
    <span class="gc-watermark" aria-hidden="true">${esc(g.mono)}</span>
    <span class="gc-top">
      <span class="gc-mark">${esc(g.mono)}</span>
      <span class="gc-flags">
        ${running ? '<span class="gc-flag live"><i></i>Detected</span>' : ''}
        <span class="gc-flag ${st.tone}">${st.tone === 'on' ? '<i></i>' : ''}${esc(st.label)}</span>
      </span>
    </span>
    <span class="gc-title">${esc(g.name)}</span>
    <span class="gc-sub">${esc(g.sub)}</span>
    <span class="gc-desc">${esc(g.desc)}</span>
    <span class="gc-foot">
      <span class="gc-src">${esc(g.source)}</span>
      <span class="gc-go">${running ? 'Connect' : (st.tone === 'on' ? 'Open' : 'Set up')} <b>→</b></span>
    </span>
  </button>`;
}

function gmRenderHub(force = false) {
  const grid = $('hubGrid');
  if (!grid) return;
  // Only rebuild the cards when a status actually changes, so the entrance
  // animation and hover states are not reset by the 6s detection poll.
  const sig = GAME_LIST.map((g) => {
    const st = gmStatus(g.id);
    return `${g.id}:${st.tone}:${st.label}:${st.running ? 1 : 0}`;
  }).join('|') + `|${state.profile && !state.profile.offline ? 'on' : 'off'}|${state.valorantReady ? '1' : '0'}`;
  if (force || grid.dataset.sig !== sig || !grid.children.length) {
    grid.dataset.sig = sig;
    grid.innerHTML = GAME_LIST.map(gmCardHTML).join('');
  }
  const auto = gmAutoOn();
  const toggle = $('hubAutoToggle');
  if (toggle) {
    toggle.setAttribute('aria-checked', String(auto));
    toggle.classList.toggle('is-off', !auto);
  }
  const sub = $('hubAutoSub');
  if (sub) sub.textContent = auto ? 'Detect a running game and switch to it' : 'Off — pick a game yourself';
  const det = $('hubDetect');
  const txt = $('hubDetectText');
  if (det && txt) {
    const picked = HUB.detected[0];
    det.classList.toggle('is-live', !!picked);
    txt.textContent = picked ? `${GAME_BY_ID[picked].name} detected` : 'No game detected';
  }
}

async function gmDetect(render = true) {
  let list = [];
  try { list = await bridge.detectGames(); } catch { list = []; }
  HUB.detected = Array.isArray(list) ? list : [];
  if (render) gmRenderHub();
  return HUB.detected;
}

async function gmToggleAuto() {
  const next = !gmAutoOn();
  await saveSettings({ autoConnect: next });
  gmRenderHub();
  toast(next ? 'Auto-connect on — SPECTRE switches to the game you launch.' : 'Auto-connect off — pick your game from the hub.', next);
  if (next) gmPollOnce();
}

async function gmPollOnce() {
  if (HUB.busy) return;
  HUB.busy = true;
  try {
    const detected = await gmDetect(false);
    gmRenderHub();
    if (!gmAutoOn()) { HUB.lastAuto = ''; return; }
    const pick = detected[0] || '';
    if (!pick) { HUB.lastAuto = ''; return; }
    if (pick === HUB.lastAuto) return;
    HUB.lastAuto = pick;
    const current = state.page;
    if (current === 'settings') return;
    const target = GAME_BY_ID[pick].page;
    if (current === target) return;
    if (!['hub', 'home'].includes(current) && !GAME_PAGE_IDS.includes(current)) return;
    if (gmIsLinked(pick)) gmOpenGame(pick, { auto: true });
    else { go('hub'); gmOpenConnect(pick, { auto: true }); }
  } finally {
    HUB.busy = false;
  }
}

function gmOpenGame(id, opts = {}) {
  const g = GAME_BY_ID[id];
  if (!g) return;
  if (id === 'valorant') { go('home'); return; }
  if (id === 'lol') {
    if (HUB.detected.includes('lol') || gmAccount('lol')) { go('lol'); return; }
    gmOpenConnect('lol', opts);
    return;
  }
  if (!gmIsLinked(id)) { gmOpenConnect(id, opts); return; }
  go(g.page);
}

function gmApplyScope() {
  const scope = state.scope || 'hub';
  document.body.dataset.scope = scope;
  document.querySelectorAll('.sidebar .nav-group[data-game="valorant"]').forEach((el) => {
    el.style.display = scope === 'valorant' ? '' : 'none';
  });
  const nav = $('gameNav');
  if (!nav) return;
  if (scope === 'hub') {
    const linked = GAME_LIST.filter((g) => g.id === 'valorant' || gmAccount(g.id) || (g.id === 'lol' && HUB.detected.includes('lol')));
    nav.innerHTML = linked.length ? `<div class="nav-group">
      <div class="nav-label">Your games</div>
      ${linked.map((g) => `<button class="nav-item" type="button" data-game-link="${g.id}" title="${esc(g.name)}"><i class="nav-game-dot" style="background:${g.accent}"></i>${esc(g.name)}</button>`).join('')}
    </div>` : '';
  } else if (GAME_BY_ID[scope] && scope !== 'valorant') {
    const g = GAME_BY_ID[scope];
    nav.innerHTML = `<div class="nav-group">
      <div class="nav-label">Playing</div>
      <button class="nav-item active" type="button" data-game-link="${g.id}" title="${esc(g.name)}"><i class="nav-game-dot" style="background:${g.accent}"></i>${esc(g.name)}</button>
      <button class="nav-item" type="button" data-page="hub" title="All games"><svg viewBox="0 0 24 24"><path d="M4 4h7v7H4V4Zm9 0h7v7h-7V4ZM4 13h7v7H4v-7Zm9 0h7v7h-7v-7Z"/></svg>All games</button>
    </div>`;
  } else {
    nav.innerHTML = '';
  }
  nav.querySelectorAll('[data-game-link]').forEach((b) => b.addEventListener('click', () => gmOpenGame(b.dataset.gameLink)));
  nav.querySelectorAll('[data-page]').forEach((b) => b.addEventListener('click', () => go(b.dataset.page)));
}

function onPageChange(page) {
  if (page === 'hub') state.scope = 'hub';
  else if (GAME_PAGE_IDS.includes(page)) state.scope = page;
  else if (page === 'settings') { /* keep current scope */ }
  else state.scope = 'valorant';
  gmApplyScope();
  if (page === 'hub') { gmRenderHub(); gmDetect(true); }
  if (GAME_PAGE_IDS.includes(page)) gmLoadPage(page);
}

/* ═══════════════════ GAME PAGES ═══════════════════ */

function gmHead(g, who, opts = {}) {
  const sub = opts.sub || g.desc;
  return `<div class="gp-head">
    <div class="gp-head-main">
      <button class="gp-back" type="button" data-hub-back>← Game Hub</button>
      <div class="gp-title-row">
        <span class="gp-monogram" style="--g:${g.accent}">${esc(g.mono)}</span>
        <div>
          <h1>${esc(g.name)}</h1>
          <p>${esc(sub)}</p>
        </div>
      </div>
    </div>
    <div class="gp-head-actions">
      ${who ? `<span class="gp-account-chip"><i style="background:${g.accent}"></i>${esc(who)}</span>` : ''}
      ${opts.change === false ? '' : '<button class="btn sm" type="button" data-change-account>Change account</button>'}
      ${opts.refresh === false ? '' : '<button class="btn sm" type="button" data-game-refresh>Refresh</button>'}
    </div>
  </div>`;
}

function gmBindPage(host) {
  host.querySelectorAll('[data-hub-back]').forEach((b) => b.addEventListener('click', () => go('hub')));
  host.querySelectorAll('[data-game-refresh]').forEach((b) => b.addEventListener('click', () => gmLoadPage(state.page, true)));
  host.querySelectorAll('[data-change-account]').forEach((b) => b.addEventListener('click', () => gmOpenConnect(state.page)));
  host.querySelectorAll('[data-open-settings]').forEach((b) => b.addEventListener('click', () => gmOpenSettings()));
  host.querySelectorAll('[data-open-url]').forEach((b) => b.addEventListener('click', () => bridge.openExternal(b.dataset.openUrl)));
}

function gmLoadingHTML(g) {
  return `${gmHead(g, '', { change: false, refresh: false })}<div class="gp-loading"><span class="gp-spinner"></span>Connecting to ${esc(g.source)}…</div>`;
}

function gmInlineConnect(g, msg) {
  return `<div class="gp-error card">
    <div class="gp-error-icon" style="color:${g.accent}">${esc(g.mono)}</div>
    <h3>Connect ${esc(g.name)}</h3>
    <p>${esc(msg)}</p>
    <div class="gp-error-actions">
      <button class="btn primary sm" type="button" data-change-account>Connect account</button>
      <button class="btn ghost sm" type="button" data-open-settings>Connections &amp; keys</button>
    </div>
  </div>`;
}

function gmErrorHTML(g, err) {
  return `${gmHead(g, 'Not connected', {})}
  <div class="gp-error card">
    <div class="gp-error-icon" style="color:${g.accent}">${esc(g.mono)}</div>
    <h3>Could not load ${esc(g.name)}</h3>
    <p>${esc(gmErrText(err))}</p>
    <div class="gp-error-actions">
      <button class="btn primary sm" type="button" data-game-refresh>Try again</button>
      <button class="btn sm" type="button" data-change-account>Change account</button>
      <button class="btn ghost sm" type="button" data-open-settings>Connections &amp; keys</button>
    </div>
  </div>`;
}

async function gmFetch(id) {
  const acc = gmAccount(id) || {};
  if (id === 'overwatch') return bridge.owProfile(acc.playerId);
  if (id === 'fortnite') return bridge.fortniteProfile(acc.name, state.settings.fortniteApiKey || '');
  if (id === 'r6') return bridge.r6Profile(acc.name, acc.platform || 'uplay', state.settings.r6ApiKey || '');
  if (id === 'cs2') return bridge.cs2Profile(acc.steam, state.settings.steamApiKey || '');
  if (id === 'dota') return bridge.dotaProfile(acc.account);
  if (id === 'lol') return bridge.lolProfile(state.settings.leaguePath || null);
  throw new Error('Unknown game');
}

function gmLoadPage(id, force = false) {
  const g = GAME_BY_ID[id];
  const host = $(id + 'Body');
  if (!g || !host) return;
  const cached = HUB.caches[id];
  if (!force && cached && Date.now() - cached.at < 45000) {
    gmPaint(id, cached.data);
    return;
  }
  if (id === 'fortnite') { gmLoadFortnite(host, force); return; }
  host.innerHTML = gmLoadingHTML(g);
  gmFetch(id).then((data) => {
    HUB.caches[id] = { at: Date.now(), data };
    if (state.page === id) gmPaint(id, data);
  }).catch((err) => {
    if (state.page !== id) return;
    host.innerHTML = gmErrorHTML(g, err);
    gmBindPage(host);
  });
}

function gmPaint(id, data) {
  const host = $(id + 'Body');
  if (!host) return;
  const gp = GAME_BY_ID[id];
  if (gp) host.style.setProperty('--g', gp.accent);
  if (id === 'overwatch') gmRenderOverwatch(data, host);
  else if (id === 'r6') gmRenderR6(host, data);
  else if (id === 'cs2') gmRenderCs2(host, data);
  else if (id === 'dota') gmRenderDota(host, data);
  else if (id === 'lol') gmRenderLol(host, data);
  gmBindPage(host);
}

/* ── Overwatch 2 ─────────────────────────────── */
function gmRenderOverwatch(data, host) {
  const g = GAME_BY_ID.overwatch;
  const p = data.player || {};
  const gen = data.general || {};
  const total = gen.total || {};
  const avg = gen.average || {};
  const ranks = data.ranks || [];
  const mode = data.mode === 'quickplay' ? 'Quickplay' : 'Competitive';
  const rankHtml = ranks.length
    ? ranks.map((r) => `<div class="gp-rank">
        ${r.rankIcon ? `<img class="gp-rank-icon" src="${esc(r.rankIcon)}" alt="">` : ''}
        <div>
          <b>${esc(gmCap(r.division))}${r.tier != null ? ` ${esc(r.tier)}` : ''}</b>
          <span>${esc(r.role)}${r.roleIcon ? ` <img class="gp-role-icon" src="${esc(r.roleIcon)}" alt="">` : ''}</span>
        </div>
      </div>`).join('')
    : '<div class="gp-rank is-empty"><div><b>Unranked</b><span>No competitive rank this season</span></div></div>';

  const heroes = (data.heroes || []).map((h) => {
    const a = h.average || {};
    return `<div class="gp-tr gp-tr-ow">
      <span class="gp-hero-cell">${h.portrait ? `<img src="${esc(h.portrait)}" alt="">` : ''}<span><b>${esc(h.name)}</b><i>${esc(gmCap(h.role))}</i></span></span>
      <span>${esc(gmHours(h.timePlayed))}</span>
      <span>${esc(gmFmt(h.gamesPlayed))}</span>
      <span>${esc(gmFmt1(h.winrate))}%</span>
      <span>${esc(gmFmt2(h.kda))}</span>
      <span>${esc(gmFmt1(a.eliminations))}</span>
      <span>${esc(gmFmt1(a.deaths))}</span>
      <span>${esc(gmFmt(Math.round(a.damage || 0)))}</span>
      <span>${esc(gmFmt(Math.round(a.healing || 0)))}</span>
    </div>`;
  }).join('');

  host.innerHTML = `
    ${gmHead(g, p.name ? `Linked · ${p.name}` : 'Linked', { sub: 'Competitive ranks, hero stats and playtime from the public Overwatch career profile.' })}
    <div class="gp-hero" style="--g:${g.accent}">
      ${p.namecard ? `<img class="gp-hero-bg" src="${esc(p.namecard)}" alt="">` : ''}
      <div class="gp-ident">
        ${p.avatar ? `<img class="gp-avatar" src="${esc(p.avatar)}" alt="">` : ''}
        <div class="gp-ident-text">
          <div class="gp-name">${esc(p.name || 'Overwatch player')}</div>
          <div class="gp-title">${esc(p.title || '')}</div>
          <div class="gp-meta">
            ${p.endorsement ? `<span>Endorsement ${esc(p.endorsement)}</span>` : ''}
            <span>${esc(mode)} stats</span>
            ${data.season ? `<span>Season ${esc(data.season)}</span>` : ''}
            ${p.lastUpdated ? `<span>Updated ${esc(gmAgo(p.lastUpdated))}</span>` : ''}
          </div>
        </div>
      </div>
      <div class="gp-ranks">${rankHtml}</div>
    </div>
    <div class="gp-kpis">
      ${gmKpi('Games played', gmFmt(gen.games_played), `${gen.games_won || 0}W · ${gen.games_lost || 0}L`)}
      ${gmKpi('Win rate', `${gmFmt1(gen.winrate)}%`)}
      ${gmKpi('K/D', gmFmt2(gen.kda))}
      ${gmKpi('Eliminations', gmFmt(total.eliminations))}
      ${gmKpi('Deaths', gmFmt(total.deaths))}
      ${gmKpi('Damage', gmFmt(Math.round(total.damage || 0)))}
      ${gmKpi('Healing', gmFmt(Math.round(total.healing || 0)))}
      ${gmKpi('Avg elims / 10m', gmFmt1(avg.eliminations))}
      ${gmKpi('Avg deaths / 10m', gmFmt1(avg.deaths))}
      ${gmKpi('Avg damage / 10m', gmFmt(Math.round(avg.damage || 0)))}
      ${gmKpi('Avg healing / 10m', gmFmt(Math.round(avg.healing || 0)))}
      ${gmKpi('Time played', gmHours(gen.time_played))}
    </div>
    <div class="card gp-table-card">
      <div class="card-head"><h2>Top heroes</h2><span class="sub">By time played · ${esc(mode.toLowerCase())}</span></div>
      ${heroes ? `<div class="gp-table gp-table-heroes">
        <div class="gp-thead"><span>Hero</span><span>Time</span><span>Games</span><span>Win %</span><span>KDA</span><span>Elims/10</span><span>Deaths/10</span><span>Damage/10</span><span>Healing/10</span></div>
        ${heroes}
      </div>` : '<div class="gp-empty">No hero stats recorded yet for this mode.</div>'}
    </div>
    <p class="gp-source">Source: ${esc(data.source || 'OverFast')} · stats from Blizzard\'s public career profile</p>`;
}

/* ── Fortnite ────────────────────────────────── */
function gmInputLabel(k) {
  const map = { keyboardMouse: 'Keyboard & mouse', gamepad: 'Controller', touch: 'Touch' };
  return map[k] || gmCap(k);
}
function gmFortniteStatsRow(label, stats) {
  if (!stats || typeof stats !== 'object') return '';
  return `<div class="gp-mode-card">
    <div class="gp-mode-name">${esc(label)}</div>
    <div class="gp-mode-grid">
      <span><b>${esc(gmFmt(stats.wins))}</b>Wins</span>
      <span><b>${esc(gmFmt1(stats.winRate))}%</b>Win rate</span>
      <span><b>${esc(gmFmt2(stats.kd))}</b>K/D</span>
      <span><b>${esc(gmFmt(stats.kills))}</b>Kills</span>
      <span><b>${esc(gmFmt(stats.matches))}</b>Matches</span>
    </div>
  </div>`;
}
function gmFortniteShopItem(it) {
  const rarity = String(it.rarity || 'Common');
  const price = it.regularPrice && it.regularPrice > it.price
    ? `<s>${esc(gmFmt(it.regularPrice))}</s>` : '';
  return `<div class="fn-item" data-rarity="${esc(rarity.toLowerCase())}">
    <div class="fn-item-img"><img src="${esc(it.image)}" alt="" loading="lazy"></div>
    <div class="fn-item-name">${esc(it.name)}</div>
    <div class="fn-item-meta">
      <span class="fn-item-price">${price}${esc(gmFmt(it.price))} <i>V</i></span>
      <span class="fn-item-rarity">${esc(rarity)}${it.bundle ? ' · bundle' : ''}</span>
    </div>
  </div>`;
}
async function gmGetFortniteShop(force) {
  if (!force && HUB.shop && Date.now() - HUB.shopAt < 20 * 60 * 1000) return HUB.shop;
  const data = await bridge.fortniteShop();
  HUB.shop = data;
  HUB.shopAt = Date.now();
  return data;
}
function gmFortniteProfileHTML(data) {
  const g = GAME_BY_ID.fortnite;
  const p = data.player || {};
  const o = data.overall || {};
  const modes = (data.modes || []).map((m) => gmFortniteStatsRow(gmCap(m.name), m.stats)).join('');
  const inputs = (data.inputs || []).map((m) => gmFortniteStatsRow(gmInputLabel(m.name), m.stats)).join('');
  return `<div class="gp-hero" style="--g:${g.accent}">
      <div class="gp-ident">
        ${p.image ? `<img class="gp-avatar" src="${esc(p.image)}" alt="">` : `<span class="gp-avatar gp-avatar-fallback" style="--g:${g.accent}">FN</span>`}
        <div class="gp-ident-text">
          <div class="gp-name">${esc(p.name || 'Fortnite player')}</div>
          <div class="gp-title">Battle Pass level ${esc(p.battlePassLevel || 0)}</div>
          <div class="gp-meta"><span>${esc(gmFmt(p.battlePassProgress))} XP</span><span>Battle Royale</span></div>
        </div>
      </div>
    </div>
    <div class="gp-kpis">
      ${gmKpi('Wins', gmFmt(o.wins))}
      ${gmKpi('Win rate', `${gmFmt1(o.winRate)}%`)}
      ${gmKpi('K/D', gmFmt2(o.kd))}
      ${gmKpi('Kills', gmFmt(o.kills))}
      ${gmKpi('Matches', gmFmt(o.matches))}
      ${gmKpi('Kills / match', gmFmt1(o.killsPerMatch))}
      ${gmKpi('Score', gmFmt(o.score))}
      ${gmKpi('Minutes played', gmFmt(Math.round(o.minutesPlayed || 0)))}
    </div>
    ${modes ? `<div class="card" style="margin-top:14px"><div class="card-head"><h2>By mode</h2><span class="sub">All inputs</span></div><div class="gp-modes">${modes}</div></div>` : ''}
    ${inputs ? `<div class="card" style="margin-top:14px"><div class="card-head"><h2>By input</h2></div><div class="gp-modes">${inputs}</div></div>` : ''}`;
}
async function gmLoadFortnite(host, force) {
  const g = GAME_BY_ID.fortnite;
  host.style.setProperty('--g', g.accent);
  const acc = gmAccount('fortnite') || {};
  host.innerHTML = `${gmHead(g, acc.name ? `Linked · ${acc.name}` : 'Not linked', { sub: 'Battle Royale stats and the daily item shop.' })}
    <div id="fnProfile"><div class="gp-loading"><span class="gp-spinner"></span>Loading Fortnite profile…</div></div>
    <div class="card gp-table-card" style="margin-top:14px">
      <div class="card-head"><h2>Item shop</h2><span class="sub">Live from fortnite-api.com · no key needed</span></div>
      <div id="fnShop"><div class="gp-loading"><span class="gp-spinner"></span>Loading the item shop…</div></div>
    </div>
    <p class="gp-source">Source: fortnite-api.com · item shop is public, stats need a free API key</p>`;
  gmBindPage(host);

  const pEl = $('fnProfile');
  if (!acc.name) {
    pEl.innerHTML = gmInlineConnect(g, 'Link your Epic display name to load Battle Royale stats. The item shop below works without an account.');
    gmBindPage(pEl);
  } else if (!gmHasKey('fortnite')) {
    pEl.innerHTML = gmInlineConnect(g, 'Your account is saved. Add a free fortnite-api.com API key in Connections to load your Battle Royale stats.');
    gmBindPage(pEl);
  } else {
    try {
      const data = await bridge.fortniteProfile(acc.name, gmKeyValue('fortnite'));
      if (!pEl.isConnected) return;
      pEl.innerHTML = gmFortniteProfileHTML(data);
    } catch (e) {
      if (!pEl.isConnected) return;
      pEl.innerHTML = `<div class="gp-error card">
        <div class="gp-error-icon" style="color:${g.accent}">FN</div>
        <h3>Fortnite stats unavailable</h3>
        <p>${esc(gmErrText(e))}</p>
        <div class="gp-error-actions">
          <button class="btn primary sm" type="button" data-change-account>Change account</button>
          <button class="btn ghost sm" type="button" data-open-settings>Connections &amp; keys</button>
        </div>
      </div>`;
      gmBindPage(pEl);
    }
  }

  const sEl = $('fnShop');
  try {
    const shop = await gmGetFortniteShop(force);
    if (!sEl.isConnected) return;
    sEl.innerHTML = shop.items && shop.items.length
      ? `<div class="fn-shop">${shop.items.map(gmFortniteShopItem).join('')}</div>`
      : '<div class="gp-empty">No shop items returned.</div>';
  } catch (e) {
    if (!sEl.isConnected) return;
    sEl.innerHTML = `<div class="gp-empty">${esc(gmErrText(e))}</div>`;
  }
}

/* ── Rainbow Six Siege ───────────────────────── */
function gmRenderR6(host, data) {
  const g = GAME_BY_ID.r6;
  const p = data.player || {};
  const a = data.account || {};
  const banned = data.banned && data.banned.isBanned;
  const rankCards = (data.ranks || []).map((r) => {
    const unranked = !r.rank || Number(r.rank) === 0;
    const d = r.details || {};
    const chips = [
      d.headshotPct != null ? `${gmFmt1(d.headshotPct)}% headshots` : '',
      d.clutches != null ? `${gmFmt(d.clutches)} clutches` : '',
      d.kills5K != null ? `${gmFmt(d.kills5K)} aces` : '',
      d.firstBloods != null ? `${gmFmt(d.firstBloods)} first bloods` : '',
      d.roundsPlayed != null ? `${gmFmt(d.roundsPlayed)} rounds` : ''
    ].filter(Boolean);
    return `<div class="gp-rankcard${unranked ? ' is-unranked' : ''}">
      <div class="gp-rankcard-top"><span>${esc(r.name)}</span><small>${r.seasonId ? `Season ${esc(r.seasonId)}` : 'Current season'}</small></div>
      <div class="gp-rankcard-main">
        <div class="gp-rank-big">${unranked ? 'Unranked' : `Rank ${esc(r.rank)}`}</div>
        <div class="gp-rank-rp">${unranked ? 'No ranked games' : `${esc(gmFmt(r.rp))} RP`}</div>
      </div>
      ${unranked ? '' : `<div class="gp-rank-sub">Season peak: Rank ${esc(r.maxRank)} · ${esc(gmFmt(r.maxRp))} RP</div>`}
      <div class="gp-rank-stats">
        <span><b>${esc(gmFmt(r.wins))}–${esc(gmFmt(r.losses))}</b>W–L</span>
        <span><b>${esc(gmFmt1(r.winRate))}%</b>Win rate</span>
        <span><b>${esc(gmFmt2(r.kd))}</b>K/D</span>
        <span><b>${esc(gmFmt(r.kills))}</b>Kills</span>
        <span><b>${esc(gmFmt(r.deaths))}</b>Deaths</span>
      </div>
      ${chips.length ? `<div class="gp-chips">${chips.map((c) => `<span>${esc(c)}</span>`).join('')}</div>` : ''}
    </div>`;
  }).join('');
  const ops = (data.operators || []).map((o) => `<div class="gp-tr gp-tr-ops">
    <span class="gp-hero-cell"><span><b>${esc(o.operator)}</b><i>${esc(gmCap(o.side))}</i></span></span>
    <span>${esc(gmFmt(o.roundsPlayed))}</span>
    <span>${esc(gmFmt(o.kills))}</span>
    <span>${esc(gmFmt(o.deaths))}</span>
    <span>${esc(gmFmt2(o.kd))}</span>
  </div>`).join('');

  host.innerHTML = `${gmHead(g, p.name ? `Linked · ${p.name}` : 'Linked', { sub: 'Ranked Flex and Solo/Duo boards plus operator stats from the Arenyze public R6 API.' })}
    <div class="gp-hero" style="--g:${g.accent}">
      <div class="gp-ident">
        ${a.avatar ? `<img class="gp-avatar" src="${esc(a.avatar)}" alt="">` : ''}
        <div class="gp-ident-text">
          <div class="gp-name">${esc(p.name || 'R6 player')}</div>
          <div class="gp-title">Level ${esc(a.level || 0)} · ${esc(String(p.platform || 'uplay').toUpperCase())}</div>
          <div class="gp-meta">${banned ? '<span class="gp-bad">Account banned</span>' : '<span>Good standing</span>'}<span>Ranked stats</span></div>
        </div>
      </div>
    </div>
    ${rankCards ? `<div class="gp-rankcards">${rankCards}</div>` : '<div class="gp-empty card">No ranked data returned for this player yet this season.</div>'}
    ${ops ? `<div class="card gp-table-card" style="margin-top:14px">
      <div class="card-head"><h2>Operators</h2><span class="sub">Ranked · sorted by rounds played</span></div>
      <div class="gp-table gp-table-ops">
        <div class="gp-thead"><span>Operator</span><span>Rounds</span><span>Kills</span><span>Deaths</span><span>K/D</span></div>
        ${ops}
      </div>
    </div>` : ''}
    <p class="gp-source">Source: Arenyze R6 public API · Ubisoft public stats</p>`;
}

/* ── Counter-Strike 2 ────────────────────────── */
function gmRenderCs2(host, data) {
  const g = GAME_BY_ID.cs2;
  const p = data.player || {};
  const s = data.stats || {};
  const body = data.hasStats
    ? `<div class="gp-kpis">
        ${gmKpi('K/D', gmFmt2(s.kd))}
        ${gmKpi('Kills', gmFmt(s.kills))}
        ${gmKpi('Deaths', gmFmt(s.deaths))}
        ${gmKpi('Headshot %', `${gmFmt1(s.hsPct)}%`, `${gmFmt(s.headshots)} HS`)}
        ${gmKpi('Accuracy', `${gmFmt1(s.accuracy)}%`, `${gmFmt(s.shotsHit)} / ${gmFmt(s.shotsFired)} shots`)}
        ${gmKpi('MVPs', gmFmt(s.mvps))}
        ${gmKpi('Matches', gmFmt(s.matchesPlayed), `${gmFmt(s.matchesWon)} won`)}
        ${gmKpi('Rounds played', gmFmt(s.roundsPlayed), `${gmFmt(s.roundsWon)} won`)}
        ${gmKpi('Damage', gmFmt(Math.round(s.damage || 0)))}
        ${gmKpi('Time played', gmHours(s.timePlayed))}
      </div>
      <div class="card gp-table-card" style="margin-top:14px">
        <div class="card-head"><h2>Weapon kills</h2><span class="sub">Lifetime · Steam</span></div>
        <div class="gp-kpis gp-kpis-4">
          ${gmKpi('AK-47', gmFmt(s.ak47Kills))}
          ${gmKpi('M4A1-S', gmFmt(s.m4a1Kills))}
          ${gmKpi('AWP', gmFmt(s.awpKills))}
          ${gmKpi('Knife', gmFmt(s.knifeKills))}
        </div>
      </div>`
    : `<div class="gp-empty card">Steam returned no CS2 (app 730) stats for this profile. The profile may be private, or Counter-Strike 2 has not been played on it.</div>`;

  host.innerHTML = `${gmHead(g, p.name ? `Linked · ${p.name}` : 'Linked', { sub: 'Counter-Strike 2 lifetime stats from the Steam Web API.' })}
    <div class="gp-hero" style="--g:${g.accent}">
      <div class="gp-ident">
        ${p.avatar ? `<img class="gp-avatar" src="${esc(p.avatar)}" alt="">` : ''}
        <div class="gp-ident-text">
          <div class="gp-name">${esc(p.name || 'Steam player')}</div>
          <div class="gp-title">SteamID ${esc(p.steamId || '')}</div>
          <div class="gp-meta">${p.countryCode ? `<span>${esc(p.countryCode)}</span>` : ''}<span>CS2 lifetime</span>${p.created ? `<span>Steam since ${esc(new Date(Number(p.created) * 1000).getFullYear())}</span>` : ''}</div>
        </div>
      </div>
      ${p.profileUrl ? `<button class="btn sm" type="button" data-open-url="${esc(p.profileUrl)}">Steam profile ↗</button>` : ''}
    </div>
    ${body}
    <p class="gp-source">Source: Steam Web API · app 730</p>`;
}

/* ── Dota 2 ──────────────────────────────────── */
function gmRenderDota(host, data) {
  const g = GAME_BY_ID.dota;
  const p = data.player || {};
  const s = data.summary || {};
  const rows = (data.matches || []).map((m) => `<div class="gp-tr gp-tr-dota">
    <span><i class="gp-res ${m.win ? 'w' : 'l'}">${m.win ? 'WIN' : 'LOSS'}</i></span>
    <span class="gp-hero-cell">${m.heroImg ? `<img src="${esc(m.heroImg)}" alt="">` : ''}<span><b>${esc(m.hero)}</b><i>${esc(m.mode)}</i></span></span>
    <span>${esc(gmFmt(m.kills))} / ${esc(gmFmt(m.deaths))} / ${esc(gmFmt(m.assists))}</span>
    <span>${esc(gmFmt2(m.kda))}</span>
    <span>${esc(gmFmt(m.gpm))}</span>
    <span>${esc(gmFmt(m.lastHits))}</span>
    <span>${esc(gmFmt(Math.round(m.heroDamage || 0)))}</span>
    <span>${esc(gmDuration(m.duration))}</span>
    <span>${esc(gmAgo(m.started))}</span>
  </div>`).join('');

  host.innerHTML = `${gmHead(g, p.name ? `Linked · ${p.name}` : 'Linked', { sub: 'Recent matches, KDA and GPM from OpenDota, the open Dota 2 stats API.' })}
    <div class="gp-hero" style="--g:${g.accent}">
      <div class="gp-ident">
        ${p.avatar ? `<img class="gp-avatar" src="${esc(p.avatar)}" alt="">` : ''}
        <div class="gp-ident-text">
          <div class="gp-name">${esc(p.name || 'Dota player')}</div>
          <div class="gp-title">Account ${esc(p.accountId)} · ${esc(p.rank || 'Not calibrated')}</div>
          <div class="gp-meta"><span>Last ${esc(s.games || 0)} matches</span><span>OpenDota</span></div>
        </div>
      </div>
      ${p.profileUrl ? `<button class="btn sm" type="button" data-open-url="${esc(p.profileUrl)}">Steam profile ↗</button>` : ''}
    </div>
    <div class="gp-kpis">
      ${gmKpi('Recent games', gmFmt(s.games))}
      ${gmKpi('Wins', gmFmt(s.wins), `${gmFmt(s.losses)} losses`)}
      ${gmKpi('Win rate', `${gmFmt1(s.winRate)}%`)}
      ${gmKpi('Avg K / D / A', `${gmFmt1(s.avgKills)} / ${gmFmt1(s.avgDeaths)} / ${gmFmt1(s.avgAssists)}`)}
      ${gmKpi('KDA', gmFmt2(s.kda))}
      ${gmKpi('Avg GPM', gmFmt(s.avgGpm))}
      ${gmKpi('Avg duration', gmDuration(s.avgDuration))}
    </div>
    <div class="card gp-table-card">
      <div class="card-head"><h2>Recent matches</h2><span class="sub">OpenDota</span></div>
      ${rows ? `<div class="gp-table gp-table-dota">
        <div class="gp-thead"><span>Result</span><span>Hero</span><span>K / D / A</span><span>KDA</span><span>GPM</span><span>LH</span><span>Damage</span><span>Length</span><span>When</span></div>
        ${rows}
      </div>` : '<div class="gp-empty">No recent matches on OpenDota for this account.</div>'}
    </div>
    <p class="gp-source">Source: OpenDota public API</p>`;
}

/* ── League of Legends ───────────────────────── */
function gmRenderLol(host, data) {
  const g = GAME_BY_ID.lol;
  const p = data.player || {};
  const rankCards = (data.ranks || []).map((r) => {
    const total = (Number(r.wins) || 0) + (Number(r.losses) || 0);
    const wr = total ? Math.round((Number(r.wins) / total) * 100) : 0;
    return `<div class="gp-rankcard">
      <div class="gp-rankcard-top"><span>${esc(r.queue)}</span><small>Ranked</small></div>
      <div class="gp-rankcard-main">
        <div class="gp-rank-big">${esc(gmCap(String(r.tier || '').toLowerCase()))} ${esc(r.division || '')}</div>
        <div class="gp-rank-rp">${esc(gmFmt(r.lp))} LP</div>
      </div>
      <div class="gp-rank-stats">
        <span><b>${esc(gmFmt(r.wins))}–${esc(gmFmt(r.losses))}</b>W–L</span>
        <span><b>${wr}%</b>Win rate</span>
      </div>
    </div>`;
  }).join('');
  const rows = (data.matches || []).map((m) => `<div class="gp-tr gp-tr-lol">
    <span><i class="gp-res ${m.win ? 'w' : 'l'}">${m.win ? 'WIN' : 'LOSS'}</i></span>
    <span class="gp-hero-cell">${m.championIcon ? `<img src="${esc(m.championIcon)}" alt="">` : ''}<span><b>${esc(m.champion)}</b><i>${esc(m.mode || '')}</i></span></span>
    <span>${esc(gmFmt(m.kills))} / ${esc(gmFmt(m.deaths))} / ${esc(gmFmt(m.assists))}</span>
    <span>${esc(gmFmt2(m.kda))}</span>
    <span>${esc(gmDuration(m.duration))}</span>
    <span>${esc(gmAgo(m.creation))}</span>
  </div>`).join('');

  host.innerHTML = `${gmHead(g, 'Local client', { sub: 'Reads the League of Legends client running on this PC. Nothing is uploaded.', change: false })}
    <div class="gp-hero" style="--g:${g.accent}">
      <div class="gp-ident">
        ${p.icon ? `<img class="gp-avatar" src="${esc(p.icon)}" alt="">` : ''}
        <div class="gp-ident-text">
          <div class="gp-name">${esc(p.name || 'Summoner')}</div>
          <div class="gp-title">Level ${esc(p.level || 0)} · Patch ${esc(p.patch || '')}</div>
          <div class="gp-meta"><span>Local client session</span><span>Nothing uploaded</span></div>
        </div>
      </div>
    </div>
    ${rankCards ? `<div class="gp-rankcards">${rankCards}</div>` : '<div class="gp-empty card">No ranked data returned by the League client yet.</div>'}
    <div class="card gp-table-card" style="margin-top:14px">
      <div class="card-head"><h2>Recent matches</h2><span class="sub">League client history</span></div>
      ${rows ? `<div class="gp-table gp-table-lol">
        <div class="gp-thead"><span>Result</span><span>Champion</span><span>K / D / A</span><span>KDA</span><span>Length</span><span>When</span></div>
        ${rows}
      </div>` : '<div class="gp-empty">No recent matches in the client history yet.</div>'}
    </div>
    <p class="gp-source">Source: Local League of Legends client (LCU)</p>`;
}

/* ═══════════════════ CONNECT MODAL ═══════════════════ */

function gmOpenSettings(focusId) {
  gmCloseConnect();
  go('settings');
  setTimeout(() => {
    const card = $('connectionsCard');
    if (card) card.scrollIntoView({ behavior: 'smooth', block: 'start' });
    const f = focusId && $(focusId);
    if (f) { try { f.focus(); } catch {} }
  }, 160);
}

function gmCloseConnect() {
  const modal = $('gameConnect');
  if (modal) modal.hidden = true;
  HUB.connectGameId = null;
}

function gmKeyNotice(id, name) {
  if (!gmNeedsKey(id) || gmHasKey(id)) return '';
  const field = { fortnite: 'setFortniteKey', r6: 'setR6Key', cs2: 'setSteamKey' }[id];
  const where = { fortnite: 'fortnite-api.com', r6: 'r6.arenyze.com', cs2: 'steamcommunity.com/dev/apikey' }[id];
  return `<div class="gc-warn">
    <div><b>${esc(name)} needs a free API key.</b><span>Get one at ${esc(where)} and paste it into Connections. You can still save your account name now.</span></div>
    <button class="btn sm" type="button" data-gc-settings="${field || ''}">Open Connections</button>
  </div>`;
}

function gmOpenConnect(id, opts = {}) {
  const g = GAME_BY_ID[id];
  const modal = $('gameConnect');
  if (!g || !modal) return;
  HUB.connectGameId = id;
  const acc = gmAccount(id) || {};
  const kicker = $('gcKicker');
  const title = $('gcTitle');
  const copy = $('gcCopy');
  const note = $('gcNote');
  const body = $('gcBody');
  kicker.textContent = `CONNECT · ${g.name}`;
  kicker.style.color = g.accent;
  note.textContent = '';
  const autoNote = opts.auto ? `<div class="gc-auto-note"><i style="background:${g.accent}"></i>${esc(g.name)} was detected running. Link your account to start tracking it.</div>` : '';

  if (id === 'overwatch') {
    title.textContent = 'Link your Overwatch 2 profile';
    copy.textContent = 'Search for your public Overwatch name (or BattleTag). SPECTRE reads your public career profile through OverFast.';
    body.innerHTML = `${autoNote}
      ${acc.name ? `<div class="gc-current">Current player: <b>${esc(acc.name)}</b></div>` : ''}
      <div class="gc-field">
        <label for="gcSearchInput">Overwatch name / BattleTag</label>
        <div class="gc-row">
          <input id="gcSearchInput" type="text" placeholder="e.g. ML7" autocomplete="off" spellcheck="false" value="${esc(acc.name || '')}">
          <button class="btn primary sm" type="button" id="gcSearchBtn">Search</button>
        </div>
      </div>
      <div id="gcResults" class="gc-results"></div>`;
    const results = $('gcResults');
    const doSearch = async () => {
      const q = $('gcSearchInput').value.trim();
      if (!q) { results.innerHTML = '<div class="gc-empty">Enter a name to search.</div>'; return; }
      results.innerHTML = '<div class="gc-empty"><span class="gp-spinner"></span>Searching OverFast…</div>';
      try {
        const res = await bridge.owSearch(q);
        const list = res.results || [];
        if (!list.length) { results.innerHTML = '<div class="gc-empty">No public Overwatch profile found for that name.</div>'; return; }
        results.innerHTML = list.map((r, i) => `<button class="gc-result" type="button" data-gc-ow="${i}">
          ${r.avatar ? `<img src="${esc(r.avatar)}" alt="">` : ''}
          <span><b>${esc(r.name)}</b><i>${esc(r.title || 'Overwatch player')}${r.isPublic === false ? ' · private profile' : ''}</i></span>
          <em>${esc(gmAgo(r.lastUpdated))}</em>
        </button>`).join('');
        results.querySelectorAll('[data-gc-ow]').forEach((b) => b.addEventListener('click', async () => {
          const r = list[Number(b.dataset.gcOw)];
          await gmSaveAccount('overwatch', { playerId: r.playerId, name: r.name, avatar: r.avatar || '' });
          gmCloseConnect();
          HUB.caches.overwatch = null;
          if (state.page === 'overwatch') gmLoadPage('overwatch', true);
          else go('overwatch');
        }));
      } catch (e) {
        results.innerHTML = `<div class="gc-empty is-error">${esc(gmErrText(e))}</div>`;
      }
    };
    $('gcSearchBtn').addEventListener('click', doSearch);
    $('gcSearchInput').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); doSearch(); } });
    $('gcSearchInput').focus();
  } else if (id === 'fortnite') {
    title.textContent = 'Link your Fortnite account';
    copy.textContent = 'Enter your exact Epic display name. Battle Royale stats come from fortnite-api.com and need a free API key; the item shop is always available.';
    body.innerHTML = `${autoNote}
      ${gmKeyNotice('fortnite', 'Fortnite')}
      <div class="gc-field"><label for="gcNameInput">Epic display name</label>
        <input id="gcNameInput" type="text" placeholder="Your exact Epic display name" autocomplete="off" spellcheck="false" value="${esc(acc.name || '')}"></div>
      <div class="gc-actions"><button class="btn primary" type="button" id="gcSaveBtn">Connect</button></div>`;
  } else if (id === 'r6') {
    title.textContent = 'Link your Rainbow Six Siege account';
    copy.textContent = 'Enter your Ubisoft name and platform. Ranked boards and operator stats come from the Arenyze public R6 API and need a free API key.';
    body.innerHTML = `${autoNote}
      ${gmKeyNotice('r6', 'Rainbow Six Siege')}
      <div class="gc-field"><label for="gcNameInput">Ubisoft name</label>
        <input id="gcNameInput" type="text" placeholder="Your Ubisoft Connect / PSN / Xbox name" autocomplete="off" spellcheck="false" value="${esc(acc.name || '')}"></div>
      <div class="gc-field"><label for="gcPlatform">Platform</label>
        <select id="gcPlatform">
          <option value="uplay"${(acc.platform || 'uplay') === 'uplay' ? ' selected' : ''}>Uplay / PC</option>
          <option value="psn"${acc.platform === 'psn' ? ' selected' : ''}>PlayStation</option>
          <option value="xbl"${acc.platform === 'xbl' ? ' selected' : ''}>Xbox</option>
        </select></div>
      <div class="gc-actions"><button class="btn primary" type="button" id="gcSaveBtn">Connect</button></div>`;
  } else if (id === 'cs2') {
    title.textContent = 'Link your Counter-Strike 2 account';
    copy.textContent = 'Enter a SteamID64, Steam profile URL or vanity name. CS2 lifetime stats come from the Steam Web API and need a free Steam API key.';
    body.innerHTML = `${autoNote}
      ${gmKeyNotice('cs2', 'Counter-Strike 2')}
      <div class="gc-field"><label for="gcNameInput">Steam ID, profile URL or vanity name</label>
        <input id="gcNameInput" type="text" placeholder="76561198… · steamcommunity.com/id/…" autocomplete="off" spellcheck="false" value="${esc(acc.steam || '')}"></div>
      <div class="gc-actions"><button class="btn primary" type="button" id="gcSaveBtn">Connect</button></div>`;
  } else if (id === 'dota') {
    title.textContent = 'Link your Dota 2 account';
    copy.textContent = 'Enter your Dota name, Steam account ID (the 32-bit number) or SteamID64. OpenDota is free and needs no key.';
    body.innerHTML = `${autoNote}
      <div class="gc-field"><label for="gcNameInput">Dota name / account ID</label>
        <input id="gcNameInput" type="text" placeholder="e.g. 1012377140 or your Dota name" autocomplete="off" spellcheck="false" value="${esc(acc.account || '')}"></div>
      <div class="gc-actions"><button class="btn primary" type="button" id="gcSaveBtn">Connect</button></div>`;
  } else if (id === 'lol') {
    title.textContent = 'Connect League of Legends';
    copy.textContent = 'SPECTRE reads your League client directly on this PC (summoner, ranks, recent matches). Start League and sign in first. No password or key is needed.';
    body.innerHTML = `${autoNote}
      ${gmKeyNotice('lol', 'League of Legends')}
      <div class="gc-field"><label for="gcLeaguePath">League folder (optional)</label>
        <input id="gcLeaguePath" type="text" placeholder="C:\\Riot Games\\League of Legends" value="${esc(state.settings.leaguePath || '')}"></div>
      <div class="gc-actions"><button class="btn primary" type="button" id="gcLolBtn">Connect to League client</button></div>`;
  } else {
    title.textContent = 'VALORANT';
    copy.textContent = 'VALORANT data comes straight from the Riot Client signed in on this PC. Make sure the Riot Client is running and signed in, then open the dashboard.';
    body.innerHTML = `<div class="gc-actions"><button class="btn primary" type="button" id="gcValBtn">Open Valorant dashboard</button></div>`;
  }

  body.querySelectorAll('[data-gc-settings]').forEach((b) => {
    b.addEventListener('click', () => gmOpenSettings(b.dataset.gcSettings || null));
  });

  const saveBtn = $('gcSaveBtn');
  if (saveBtn) {
    saveBtn.addEventListener('click', async () => {
      const name = ($('gcNameInput') && $('gcNameInput').value || '').trim();
      if (!name) { note.textContent = 'Enter a name first.'; return; }
      note.textContent = '';
      let data = { name };
      if (id === 'r6') data = { name, platform: ($('gcPlatform') && $('gcPlatform').value) || 'uplay' };
      if (id === 'cs2') data = { steam: name };
      if (id === 'dota') data = { account: name };
      await gmSaveAccount(id, data);
      HUB.caches[id] = null;
      gmCloseConnect();
      if (gmNeedsKey(id) && !gmHasKey(id)) {
        const field = { fortnite: 'setFortniteKey', r6: 'setR6Key', cs2: 'setSteamKey' }[id];
        toast('Account saved — add the API key to load stats.');
        gmOpenSettings(field);
        return;
      }
      if (state.page === GAME_BY_ID[id].page) gmLoadPage(id, true);
      else go(GAME_BY_ID[id].page);
    });
  }
  const lolBtn = $('gcLolBtn');
  if (lolBtn) {
    lolBtn.addEventListener('click', async () => {
      const p = ($('gcLeaguePath') && $('gcLeaguePath').value || '').trim();
      if (p !== (state.settings.leaguePath || '')) await saveSettings({ leaguePath: p });
      gmCloseConnect();
      HUB.caches.lol = null;
      if (state.page === 'lol') gmLoadPage('lol', true);
      else go('lol');
    });
  }
  const valBtn = $('gcValBtn');
  if (valBtn) valBtn.addEventListener('click', () => { gmCloseConnect(); go('home'); });

  modal.hidden = false;
}

/* ═══════════════════ CONNECTIONS SETTINGS ═══════════════════ */

function gmSyncConnections() {
  const s = state.settings || {};
  const pairs = [['setFortniteKey', 'fortniteApiKey'], ['setR6Key', 'r6ApiKey'], ['setSteamKey', 'steamApiKey'], ['setLeaguePath', 'leaguePath']];
  pairs.forEach(([elId, key]) => {
    const el = $(elId);
    if (el && document.activeElement !== el) el.value = s[key] || '';
  });
}

function gmInitConnections() {
  const pairs = [['setFortniteKey', 'fortniteApiKey'], ['setR6Key', 'r6ApiKey'], ['setSteamKey', 'steamApiKey'], ['setLeaguePath', 'leaguePath']];
  pairs.forEach(([elId, key]) => {
    const el = $(elId);
    if (!el || el.__bound) return;
    el.__bound = true;
    el.addEventListener('change', async () => {
      const patch = {};
      patch[key] = el.value.trim();
      await saveSettings(patch);
      HUB.caches = {};
      HUB.shop = null;
      gmRenderHub();
      toast('Saved.', true);
      if (state.page && GAME_PAGE_IDS.includes(state.page)) gmLoadPage(state.page, true);
    });
  });
  document.querySelectorAll('[data-open-url]').forEach((b) => {
    if (b.__boundUrl) return;
    b.__boundUrl = true;
    b.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      bridge.openExternal(b.dataset.openUrl);
    });
  });
  gmSyncConnections();
}

/* ═══════════════════ INIT ═══════════════════ */

async function initGameHub() {
  const grid = $('hubGrid');
  if (grid && !grid.__bound) {
    grid.__bound = true;
    grid.addEventListener('click', (e) => {
      const card = e.target.closest('[data-open-game]');
      if (!card) return;
      gmOpenGame(card.dataset.openGame);
    });
  }
  const autoBtn = $('hubAutoToggle');
  if (autoBtn && !autoBtn.__bound) {
    autoBtn.__bound = true;
    autoBtn.addEventListener('click', gmToggleAuto);
  }
  const keysBtn = $('hubKeysBtn');
  if (keysBtn && !keysBtn.__bound) {
    keysBtn.__bound = true;
    keysBtn.addEventListener('click', () => gmOpenSettings());
  }
  const hubDiscordBtn = $('hubDiscordBtn');
  if (hubDiscordBtn && !hubDiscordBtn.__bound) {
    hubDiscordBtn.__bound = true;
    hubDiscordBtn.addEventListener('click', () => bridge.openExternal('https://discord.gg/nyllism'));
  }
  const modal = $('gameConnect');
  if (modal && !modal.__bound) {
    modal.__bound = true;
    modal.addEventListener('click', (e) => { if (e.target === modal) gmCloseConnect(); });
    const close = $('gcClose');
    if (close) close.addEventListener('click', gmCloseConnect);
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && modal && !modal.hidden) gmCloseConnect();
    });
  }
  gmInitConnections();
  window.__spectreHubRefresh = () => { if (state.page === 'hub') gmRenderHub(); };

  const detected = await gmDetect(false);
  gmRenderHub();
  state.scope = 'hub';
  if (gmAutoOn() && detected.length) {
    const pick = detected[0];
    HUB.lastAuto = pick;
    if (gmIsLinked(pick)) {
      if (pick === 'valorant') go('home');
      else if (pick === 'lol') go('lol');
      else go(GAME_BY_ID[pick].page);
    } else {
      go('hub');
      gmOpenConnect(pick, { auto: true });
    }
  } else {
    go('hub');
  }
  if (!HUB.timer) HUB.timer = setInterval(gmPollOnce, 6000);
}
