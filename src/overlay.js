'use strict';

const $ = (id) => document.getElementById(id);
const bridge = window.api;

let columns = { rank: true, level: false, form: true, winRate: true };
let assets = { agents: {} };
let latestPayload = null;
let picks = null;
let picksMatch = null;
let picksLoading = false;

fetch('assets.json')
  .then((r) => r.json())
  .then((a) => {
    assets = a || assets;
    if (latestPayload) render(latestPayload);
  })
  .catch(() => {});

function agentInfo(name) {
  if (!name) return null;
  const key = String(name).toLowerCase();
  return Object.values(assets.agents || {}).find((a) => a.n.toLowerCase() === key) || null;
}

function colTemplate() {
  const parts = ['24px', '1fr'];
  if (columns.rank) parts.push('74px');
  if (columns.level) parts.push('32px');
  if (columns.form) parts.push('60px');
  if (columns.winRate) parts.push('34px');
  return parts.join(' ');
}

function escapeHtml(value) {
  return String(value == null ? '' : value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function iconImg(url, fallback) {
  if (!url) return `<span class="icon" style="display:grid;place-items:center;color:var(--muted);font-size:10px;">${escapeHtml(fallback || '?')}</span>`;
  return `<img class="icon" src="${escapeHtml(url)}" alt="" onerror="this.style.display='none'" />`;
}

function waiting(message) {
  $('phaseTag').textContent = 'STANDBY';
  $('phaseTag').classList.remove('live');
  $('body').innerHTML = `<div class="waiting">${escapeHtml(message)}</div>`;
}

function formPills(form) {
  const list = form || [];
  if (!list.length) return '<span class="form empty">—</span>';
  return `<span class="form">${list
    .map((x) => `<i class="${x === 'W' ? 'w' : 'l'}">${x === 'W' ? 'W' : 'L'}</i>`)
    .join('')}</span>`;
}

function picksBlock(data) {
  if (!data || data.phase !== 'agent-select') return '';
  const onMap = picks && picks.onMap && picks.onMap.length;
  const list = onMap ? picks.onMap : (picks && picks.overall) || [];
  const label = onMap ? `YOUR BEST ON ${String(data.map || '').toUpperCase()}` : 'YOUR BEST AGENTS';
  if (picksLoading) {
    return `<div class="picks"><div class="picks-head">${escapeHtml(label)}</div>
      <div class="picks-loading">Reading your match history…</div></div>`;
  }
  if (!list.length) return '';
  const rows = list
    .map((p, i) => {
      const info = agentInfo(p.agent);
      return `<div class="pick ${i === 0 ? 'best' : ''}">
        ${info && info.i ? `<img src="${escapeHtml(info.i)}" alt="">` : '<span class="pick-icon"></span>'}
        <span class="pick-n">${escapeHtml(p.agent)}</span>
        <span class="pick-g">${p.games}g</span>
        <span class="pick-w">${p.wr}%</span>
        <span class="pick-a">${p.acs} ACS</span>
      </div>`;
    })
    .join('');
  return `<div class="picks"><div class="picks-head">${escapeHtml(label)}</div>${rows}</div>`;
}

function render(payload) {
  if (!payload) return;
  latestPayload = payload;
  if (payload.error) {
    $('body').innerHTML = `<div class="error">${escapeHtml(payload.error)}</div>`;
    return;
  }
  const data = payload.data;
  if (!data) {
    waiting('Waiting for a match…');
    return;
  }

  const inGame = data.phase === 'in-game';
  $('phaseTag').textContent = inGame ? 'LIVE' : 'SELECT';
  $('phaseTag').classList.toggle('live', inGame);

  if (data.phase === 'agent-select' && data.matchId && picksMatch !== data.matchId) {
    picksMatch = data.matchId;
    picks = null;
    picksLoading = true;
    bridge
      .getAgentPicks(data.map)
      .then((p) => {
        picks = p;
        picksLoading = false;
        if (latestPayload) render(latestPayload);
      })
      .catch(() => {
        picksLoading = false;
        if (latestPayload) render(latestPayload);
      });
  }

  const me = data.me || {};
  const meStats = me.stats || {};
  const players = data.players || [];
  const blue = players.filter((p) => p.team === 'Blue');
  const red = players.filter((p) => p.team === 'Red');

  function row(p) {
    const s = p.stats || {};
    const wr = s.winRate != null ? s.winRate : null;
    const wrClass = wr == null ? '' : wr >= 55 ? 'good' : wr <= 40 ? 'bad' : '';
    const smurf = p.smurf ? '<span class="smurf-flag">!</span>' : '';
    const cells = [];
    cells.push(iconImg(p.agentIcon, (p.agent || '?').charAt(0)));
    cells.push(`<span class="name ${p.smurf ? 'smurf' : ''}">${escapeHtml(p.label || p.name || 'Unknown')}${smurf}</span>`);
    if (columns.rank) cells.push(`<span class="rank">${escapeHtml(s.tierName || p.tierName || '—')}</span>`);
    if (columns.level) cells.push(`<span class="lvl">${s.level ? `L${s.level}` : '—'}</span>`);
    if (columns.form) cells.push(formPills(s.form));
    if (columns.winRate) cells.push(`<span class="wr ${wrClass}">${wr != null ? `${wr}%` : '—'}</span>`);
    return `<div class="row" style="grid-template-columns:${colTemplate()}">${cells.join('')}</div>`;
  }

  function teamBlock(label, colorClass, list) {
    return `<div class="team">
      <div class="team-head ${colorClass}"><span class="dot"></span>${label}<span class="count">${list.length}</span></div>
      ${list.length ? list.map(row).join('') : '<div class="empty">No players</div>'}
    </div>`;
  }

  const meRank = meStats.tierName || me.tierName || '—';
  const meWr = meStats.winRate != null ? `${meStats.winRate}%` : '—';
  const meLvl = meStats.level ? `L${meStats.level}` : '—';
  const meRr = meStats.rr != null ? `${meStats.rr} RR` : '';

  $('body').innerHTML = `
    <div class="head"><span class="map">${escapeHtml(data.map || 'Unknown')}</span><span class="mode">${escapeHtml(data.mode || '')}</span></div>
    <div class="me">
      ${iconImg(me.agentIcon, (me.agent || '?').charAt(0))}
      <div class="info">
        <div class="name">${escapeHtml(me.agent || '—')}</div>
        <div class="sub">${escapeHtml(me.label || '')}</div>
      </div>
      <div class="stats">
        <div class="rank">${escapeHtml(meRank)}${meRr ? ` · ${meRr}` : ''}</div>
        <div class="meta">${meLvl} · ${meWr} WR${meStats.kd ? ` · ${meStats.kd} K/D` : ''}</div>
      </div>
    </div>
    ${picksBlock(data)}
    ${teamBlock('YOUR TEAM', 'blue', blue)}
    ${teamBlock('ENEMY TEAM', 'red', red)}`;
}

bridge.onLive(render);
bridge.onOverlayState((state) => {
  const button = $('btnLock');
  button.textContent = state && state.clickThrough ? 'unlock' : 'lock';
  $('dragBar').classList.toggle('draggable', Boolean(state && !state.clickThrough));
  if (state && state.columns) columns = { ...columns, ...state.columns };
});

$('btnLock').addEventListener('click', () => bridge.toggleOverlayLock());
$('btnClose').addEventListener('click', () => bridge.stopOverlay());

let dragging = false;
let lastX = 0;
let lastY = 0;
const bar = $('dragBar');

bar.addEventListener('mousedown', (event) => {
  if (event.target.closest('button')) return;
  dragging = true;
  lastX = event.screenX;
  lastY = event.screenY;
});

window.addEventListener('mousemove', (event) => {
  if (!dragging) return;
  const dx = event.screenX - lastX;
  const dy = event.screenY - lastY;
  lastX = event.screenX;
  lastY = event.screenY;
  if (dx || dy) bridge.overlayDrag({ dx, dy });
});

window.addEventListener('mouseup', () => {
  dragging = false;
});

bridge
  .getSettings()
  .then((s) => {
    if (s && s.overlayColumns) columns = { ...columns, ...s.overlayColumns };
    if (s && s.overlayTheme) document.body.dataset.theme = s.overlayTheme;
    if (s && s.performanceMode) document.body.classList.add('perf');
  })
  .catch(() => {});

waiting('Waiting for a match…');
