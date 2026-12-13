'use strict';

const $ = (id) => document.getElementById(id);
const bridge = window.bridge;
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const LIFETIME = 45000;
let remaining = LIFETIME;
let paused = false;
let currentId = '';

function signed(n) {
  const v = Number(n);
  if (!Number.isFinite(v)) return '—';
  return `${v > 0 ? '+' : ''}${v}`;
}

function tick() {
  if (!paused) remaining -= 250;
  $('pmTimer').style.width = `${Math.max(0, (remaining / LIFETIME) * 100)}%`;
  if (remaining <= 0) close();
}

function close() {
  clearInterval(timer);
  try { bridge.closeWindow(); } catch { window.close(); }
}

let timer = null;

function badges(m) {
  const out = [];
  if (m.ace) out.push([`${m.ace} ACE`, 'gold']);
  if (m.clutch) out.push([`${m.clutch} clutch${m.clutch > 1 ? 'es' : ''}`, 'good']);
  if (m.fb >= 3) out.push([`${m.fb} first bloods`, 'blue']);
  if (m.kast >= 80) out.push(['KAST 80%+', 'good']);
  if (m.impact >= 360) out.push(['High impact', 'good']);
  if (m.flawless) out.push([`${m.flawless} flawless`, 'good']);
  return out
    .slice(0, 5)
    .map(([t, c]) => `<span class="pm-badge ${c}">${esc(t)}</span>`)
    .join('');
}

async function boot() {
  $('pmClose').addEventListener('click', close);
  $('pm').addEventListener('mouseenter', () => { paused = true; });
  $('pm').addEventListener('mouseleave', () => { paused = false; });
  timer = setInterval(tick, 250);

  try {
    currentId = await bridge.pendingPostMatch();
    if (!currentId) {
      $('pmBody').innerHTML = '<div class="pm-loading">No match to show.</div>';
      return;
    }
    const s = await bridge.getMatchSummary(currentId);
    if (!s) throw new Error('Match unavailable');
    render(s);
  } catch (e) {
    $('pmBody').innerHTML = `<div class="pm-loading">Could not read the match: ${esc(e.message || e)}</div>`;
  }
}

function render(s) {
  const deep = s.deep || {};
  const P = deep.p || {};
  const players = s.players || [];
  const mePu = deep.me || '';
  const me = players.find((p) => p.puuid === mePu) || players[0] || {};
  const m = P[me.puuid] || {};
  const mine = players.filter((p) => p.team === s.myTeam);
  const mvp = players.slice().sort((a, b) => (b.acs || 0) - (a.acs || 0))[0] || {};
  const when = s.start
    ? new Date(s.start).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })
    : '';
  const grade = (v) => {
    const n = Number(v) || 0;
    if (n >= 850) return ['S', 's'];
    if (n >= 700) return ['A', 'a'];
    if (n >= 550) return ['B', 'b'];
    if (n >= 400) return ['C', 'c'];
    return ['D', 'd'];
  };
  const rg = grade(m.rating);

  const top = mine
    .slice()
    .sort((a, b) => (b.acs || 0) - (a.acs || 0))
    .slice(0, 3);

  $('pmBody').innerHTML = `
    <div class="pm-hero">
      <div>
        <span class="pm-result ${s.won ? 'win' : 'loss'}">${s.won ? 'VICTORY' : 'DEFEAT'}</span>
        <div class="pm-map">${esc(s.map)}</div>
        <div class="pm-meta">${esc((s.mode || '').toUpperCase())} · ${s.duration || 0} min${when ? ` · ${esc(when)}` : ''}</div>
      </div>
      <div class="pm-score">
        <span class="${s.won ? 'w' : 'l'}">${s.roundsWon}</span>
        <span class="dash">—</span>
        <span class="${s.won ? 'l' : 'w'}">${s.roundsLost}</span>
      </div>
    </div>

    <div class="pm-stats">
      <div class="pm-stat accent"><div class="k">SPECTRE</div><div class="v" style="display:flex;align-items:center;gap:6px">${m.rating ?? '—'}${m.rating ? `<i class="grade g-${rg[1]}">${rg[0]}</i>` : ''}</div></div>
      <div class="pm-stat"><div class="k">ACS</div><div class="v">${m.acs ?? '—'}</div></div>
      <div class="pm-stat"><div class="k">KAST</div><div class="v">${m.kast != null ? `${m.kast}%` : '—'}</div></div>
      <div class="pm-stat"><div class="k">K / D / A</div><div class="v" style="font-size:16px">${me.kills || 0}/${me.deaths || 0}/${me.assists || 0}</div></div>
      <div class="pm-stat"><div class="k">ADR</div><div class="v">${m.adr ?? '—'}</div></div>
      <div class="pm-stat"><div class="k">Damage Δ</div><div class="v" style="color:${(m.dd || 0) >= 0 ? 'var(--success)' : 'var(--accent)'}">${signed(m.dd)}</div></div>
    </div>

    ${badges(m) ? `<div class="pm-badges">${badges(m)}</div>` : ''}

    <div class="pm-section">
      <h3>Match MVP</h3>
      <div class="pm-row mvp">
        ${mvp.agentIcon ? `<img src="${esc(mvp.agentIcon)}" alt="">` : '<span></span>'}
        <span class="n">${esc(mvp.name || '—')} <span>${esc(mvp.agent || '')}</span></span>
        <span class="v"><b>${mvp.acs || 0}</b> ACS</span>
        <span class="v">${mvp.kills || 0}/${mvp.deaths || 0}</span>
      </div>
    </div>

    <div class="pm-section">
      <h3>Your team</h3>
      ${top.map((p) => `<div class="pm-row">
        ${p.agentIcon ? `<img src="${esc(p.agentIcon)}" alt="">` : '<span></span>'}
        <span class="n">${esc(p.name || '—')} <span>${esc(p.agent || '')}</span></span>
        <span class="v"><b>${p.acs || 0}</b> ACS</span>
        <span class="v">${p.kills || 0}/${p.deaths || 0}</span>
      </div>`).join('')}
    </div>
  `;

  const actions = document.createElement('div');
  actions.className = 'pm-actions';
  actions.innerHTML = `
    <button class="pm-btn" id="pmDismiss">Dismiss</button>
    <button class="pm-btn primary" id="pmOpen">Open full report</button>`;
  $('pmBody').appendChild(actions);
  $('pmDismiss').addEventListener('click', close);
  $('pmOpen').addEventListener('click', async () => {
    clearInterval(timer);
    await bridge.openMatchInMain(currentId);
  });
}

boot();
