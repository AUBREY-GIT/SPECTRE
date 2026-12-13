'use strict';
/* ═══════════════════════════════════════════════════════════════════════
   LIBRARY — crosshair lab, personal lineups, reference database
   ═══════════════════════════════════════════════════════════════════════ */

/* WebView2 does not implement window.prompt, so every text prompt in the app
   goes through this modal instead. */
function askText({ title, label, value = '', ok = 'OK', multiline = false }) {
  return new Promise((resolve) => {
    const host = document.createElement('div');
    host.className = 'modal';
    host.innerHTML = `<div class="modal-card" style="max-width:460px">
      <div class="modal-head"><h2>${esc(title)}</h2><button class="modal-x" data-x>&times;</button></div>
      <label class="field"><span>${esc(label)}</span>
        ${multiline
      ? `<textarea rows="4" id="askInput">${esc(value)}</textarea>`
      : `<input type="text" id="askInput" value="${esc(value)}">`}
      </label>
      <div class="modal-actions">
        <button class="btn" data-cancel>Cancel</button>
        <button class="btn primary" data-ok>${esc(ok)}</button>
      </div>
    </div>`;
    document.body.appendChild(host);
    const input = host.querySelector('#askInput');
    const done = (v) => { if (host.parentNode) host.remove(); resolve(v); };
    host.querySelector('[data-x]').addEventListener('click', () => done(null));
    host.querySelector('[data-cancel]').addEventListener('click', () => done(null));
    host.querySelector('[data-ok]').addEventListener('click', () => done(input.value));
    host.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !multiline) { e.preventDefault(); done(input.value); }
      if (e.key === 'Escape') done(null);
    });
    setTimeout(() => { input.focus(); if (input.select) input.select(); }, 40);
  });
}

async function copyText(text) {
  try { await navigator.clipboard.writeText(text); return true; } catch {}
  try {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.cssText = 'position:fixed;left:-9999px;top:0';
    document.body.appendChild(ta);
    ta.focus();
    ta.select();
    const ok = document.execCommand('copy');
    ta.remove();
    return ok;
  } catch { return false; }
}

/* ── crosshair model ───────────────────────── */
const XH_DEFAULTS = {
  c: 0, u: 'FFFFFFFF', h: 1, t: 1, o: 0.5, d: 0, z: 2, a: 1, m: 0, f: 1, s: 1,
  '0b': 1, '0l': 6, '0v': 6, '0g': 0, '0o': 3, '0a': 0.8, '0t': 2, '0m': 0, '0f': 1,
  '1b': 1, '1l': 2, '1v': 2, '1g': 0, '1o': 10, '1a': 0.35, '1t': 2, '1m': 1, '1f': 1
};
const XH_ORDER = ['c', 'u', 'h', 't', 'o', 'd', 'z', 'a', 'm', 'f', 's',
  '0b', '0l', '0v', '0g', '0o', '0a', '0t', '0m', '0f',
  '1b', '1l', '1v', '1g', '1o', '1a', '1t', '1m', '1f'];
const XH_COLORS = ['#FFFFFF', '#3BE06B', '#B6E33C', '#D9E33C', '#F2E33C', '#4CE0E0', '#F06ED2', '#F24A4A'];

let XH = { ...XH_DEFAULTS, c: 5, h: 0, '0l': 4, '0o': 2, '0a': 1, '0f': 0, '1b': 0 };
let LIB = { crosshairs: [], lineups: [] };

const XH_PRESETS = [
  { name: 'TenZ', by: 'cyan, short lines', code: '0;s;1;P;c;5;o;0;f;0;0l;2;0v;2;0g;1;0o;1;0a;1;0f;0;1b;0' },
  { name: 'aspas', by: 'white, zero gap', code: '0;P;h;0;0l;4;0o;0;0a;1;0f;0;1b;0' },
  { name: 'Demon1', by: 'thin white cross', code: '0;p;0;s;1;P;o;1;f;0;0t;1;0l;3;0o;2;0a;1;0f;0;1b;0;A;o;1;0t;1;0l;3;0o;2;0a;1;0f;0;1b;0;S;c;1;o;1' },
  { name: 'Zekken', by: 'green dot', code: '0;s;1;P;c;1;t;2;o;1;d;1;0b;0;1b;0;S;b;1;c;8;s;0.823' },
  { name: 'nAts', by: 'tiny outlined cross', code: '0;P;c;1;o;1.000;0a;1.000;0l;2;0t;1;0o;2;0f;0;1b;0' },
  { name: 'ScreaM', by: 'cyan square dot', code: '0;s;1;P;c;5;o;1;d;1;z;3;f;0;0t;6;0l;0;0a;1;0f;0;1b;0;S;c;6;s;0.949;o;1' },
  { name: 'Boaster', by: 'green dot', code: '0;s;1;P;c;1;o;1;d;1;0l;0;0o;2;0a;1;0f;0;1t;0;1l;0;1o;0;1a;0;S;c;1;o;1' },
  { name: 'Classic white', by: 'all-rounder', code: '0;P;o;1;0l;5;0a;1;0f;0;1b;0' },
  { name: 'High contrast', by: 'thick cyan', code: '0;P;c;5;t;2;o;1;d;1;0t;3;0o;4;0a;1;0f;0;1b;0' },
  { name: 'Thin outlined', by: 'precision', code: '0;P;o;1;0t;1;0l;3;0o;2;0a;1;0f;0;1b;0' }
];

function xhNum(n) {
  const v = Number(n);
  if (!Number.isFinite(v)) return '0';
  return String(Math.round(v * 1000) / 1000);
}

function parseCrosshair(code) {
  if (!code || typeof code !== 'string') return null;
  const parts = code.trim().replace(/\s+/g, '').split(';');
  if (parts[0] !== '0') return null;
  let start = parts.indexOf('P');
  if (start < 0) return null;
  const out = { ...XH_DEFAULTS };
  for (let i = start + 1; i < parts.length; i += 2) {
    const k = parts[i];
    if (!k) break;
    if (k === 'A' || k === 'S') break;
    const v = parts[i + 1];
    if (v === undefined) return null;
    if (k === 'u') { out.u = String(v).toUpperCase(); continue; }
    if (!(k in XH_DEFAULTS)) continue;
    const n = Number(v);
    if (Number.isFinite(n)) out[k] = n;
  }
  return out;
}

function buildCrosshair(x) {
  const t = ['0', 'P'];
  for (const k of XH_ORDER) {
    if (k === 'u') {
      if (Number(x.c) !== 8) continue;
      t.push('u', String(x.u || 'FFFFFFFF').toUpperCase());
      continue;
    }
    const v = x[k];
    if (v === undefined) continue;
    if (String(xhNum(v)) === String(xhNum(XH_DEFAULTS[k]))) continue;
    t.push(k, xhNum(v));
  }
  return t.length > 2 ? t.join(';') : '0';
}

function xhColor(x) {
  if (Number(x.c) === 8) {
    const hex = String(x.u || 'FFFFFFFF').slice(0, 6);
    return /^[0-9a-f]{6}$/i.test(hex) ? `#${hex}` : '#ffffff';
  }
  return XH_COLORS[Number(x.c)] || '#ffffff';
}

function crosshairSVG(x, size) {
  const S = size || 160;
  const cx = S / 2;
  const cy = S / 2;
  const U = S / 160;
  const color = xhColor(x);
  const outOn = Number(x.h) === 1;
  const outT = Math.max(0.5, Number(x.t || 1) * 1.1 * U);
  const outA = Number(x.o ?? 0.5);
  const pieces = [];

  const line = (rx, ry, rw, rh, alpha) => {
    pieces.push(`<rect x="${rx}" y="${ry}" width="${rw}" height="${rh}" fill="${color}" opacity="${alpha}"${outOn ? ` stroke="rgba(0,0,0,${outA})" stroke-width="${outT}"` : ''} />`);
  };

  const drawSet = (p, on) => {
    if (!Number(on)) return;
    const alpha = Number(x[p + 'a'] ?? 0.8);
    const th = Math.max(1, Number(x[p + 't'] || 2) * 1.5 * U);
    const len = Number(x[p + 'l'] || 0) * 3.1 * U;
    const gap = Number(x[p + 'o'] || 0) * 2.1 * U;
    const sep = Number(x[p + 'g'] || 0) === 1;
    const vlen = sep ? Number(x[p + 'v'] || 0) * 3.1 * U : len;
    const half = th / 2;
    // left / right
    line(cx - gap - len, cy - half, len, th, alpha);
    line(cx + gap, cy - half, len, th, alpha);
    // top / bottom
    line(cx - half, cy - gap - vlen, th, vlen, alpha);
    line(cx - half, cy + gap, th, vlen, alpha);
  };

  drawSet('0', x['0b']);
  drawSet('1', x['1b']);

  if (Number(x.d) === 1) {
    const z = Math.max(1, Number(x.z || 2) * 1.5 * U);
    const a = Number(x.a ?? 1);
    pieces.push(`<rect x="${cx - z / 2}" y="${cy - z / 2}" width="${z}" height="${z}" fill="${color}" opacity="${a}"${outOn ? ` stroke="rgba(0,0,0,${outA})" stroke-width="${outT}"` : ''} />`);
  }

  return `<svg viewBox="0 0 ${S} ${S}" width="${S}" height="${S}">${pieces.join('')}</svg>`;
}

/* ── crosshair page ────────────────────────── */
function renderCrosshairs() {
  const stage = $('xhStage');
  if (!stage) return;
  stage.innerHTML = crosshairSVG(XH, 168);
  $('xhCode').textContent = buildCrosshair(XH);
  $('xhLabel').textContent = barLabel();

  const sw = $('xhSwatches');
  sw.innerHTML = XH_COLORS.map((c, i) => `<button class="xh-swatch ${Number(XH.c) === i ? 'on' : ''}" data-col="${i}" style="--sw:${c}" title="Colour ${i}"></button>`).join('')
    + `<label class="xh-swatch custom ${Number(XH.c) === 8 ? 'on' : ''}" title="Custom colour">
         <input type="color" id="xhCustomColor" value="${xhColor(XH)}" />
       </label>`;
  sw.querySelectorAll('[data-col]').forEach((b) => b.addEventListener('click', () => {
    XH.c = Number(b.dataset.col);
    renderCrosshairs();
  }));
  const cc = $('xhCustomColor');
  if (cc) cc.addEventListener('input', (e) => {
    XH.c = 8;
    XH.u = `${e.target.value.replace('#', '').toUpperCase()}FF`;
    renderCrosshairs();
  });

  $('xhControls').innerHTML = `
    ${xhToggle('Outlines', 'h')}
    ${xhRange('Outline thickness', 't', 1, 6, 1)}
    ${xhRange('Outline opacity', 'o', 0, 1, 0.05)}
    ${xhToggle('Centre dot', 'd')}
    ${xhRange('Dot thickness', 'z', 1, 6, 1)}
    ${xhRange('Dot opacity', 'a', 0, 1, 0.05)}
    <div class="hr" style="height:1px;background:var(--line)"></div>
    ${xhToggle('Inner lines', '0b')}
    ${xhRange('Inner length', '0l', 0, 20, 1)}
    ${xhRange('Inner thickness', '0t', 0, 10, 1)}
    ${xhRange('Inner gap', '0o', 0, 20, 1)}
    ${xhRange('Inner opacity', '0a', 0, 1, 0.05)}
    ${xhToggle('Inner firing error', '0f')}
    <div class="hr" style="height:1px;background:var(--line)"></div>
    ${xhToggle('Outer lines', '1b')}
    ${xhRange('Outer length', '1l', 0, 10, 1)}
    ${xhRange('Outer thickness', '1t', 0, 10, 1)}
    ${xhRange('Outer gap', '1o', 0, 40, 1)}
    ${xhRange('Outer opacity', '1a', 0, 1, 0.05)}
  `;

  $('xhControls').querySelectorAll('[data-xh]').forEach((el) => {
    const evt = el.type === 'checkbox' ? 'change' : 'input';
    el.addEventListener(evt, () => {
      const k = el.dataset.xh;
      XH[k] = el.type === 'checkbox' ? (el.checked ? 1 : 0) : Number(el.value);
      const save = document.activeElement === el;
      renderCrosshairs();
      if (save) {
        const again = $('xhControls').querySelector(`[data-xh="${k}"]`);
        if (again) again.focus();
      }
    });
  });

  renderXhPresets();
}

function barLabel() {
  if (Number(XH.d) === 1 && Number(XH['0b']) === 0) return 'Dot';
  if (Number(XH['0b']) === 0) return 'Custom';
  return Number(XH['1b']) === 1 ? 'Cross + outer' : 'Cross';
}

function xhToggle(label, key) {
  return `<label class="field row"><span>${label}</span><input type="checkbox" data-xh="${key}" ${Number(XH[key]) ? 'checked' : ''}></label>`;
}
function xhRange(label, key, min, max, step) {
  const v = Number(XH[key]);
  return `<label class="field">
    <span>${label} <b style="color:var(--text)">${xhNum(v)}</b></span>
    <input type="range" data-xh="${key}" min="${min}" max="${max}" step="${step}" value="${v}" />
  </label>`;
}

function renderXhPresets() {
  const host = $('xhPresets');
  if (!host) return;
  const cards = [
    ...XH_PRESETS.map((p) => ({ ...p, saved: false })),
    ...(LIB.crosshairs || []).map((c) => ({ name: c.name, by: 'saved', code: c.code, saved: true, id: c.id }))
  ];
  host.innerHTML = cards.map((p) => {
    const parsed = parseCrosshair(p.code);
    const prev = parsed ? crosshairSVG(parsed, 64) : '';
    return `<div class="xh-card" data-code="${esc(p.code)}">
      <div class="xh-prev">${prev}</div>
      <div class="xh-info">
        <b>${esc(p.name)}</b>
        <span>${esc(p.by)}</span>
      </div>
      ${p.saved ? `<button class="xh-del" data-del="${esc(p.id)}" title="Delete">×</button>` : ''}
    </div>`;
  }).join('') || '<div class="rep-empty">No presets yet.</div>';

  host.querySelectorAll('.xh-card').forEach((c) => c.addEventListener('click', (e) => {
    if (e.target.closest('[data-del]')) return;
    const parsed = parseCrosshair(c.dataset.code);
    if (!parsed) { toast('That code could not be read.'); return; }
    XH = parsed;
    renderCrosshairs();
    toast('Crosshair loaded.', true);
  }));
  host.querySelectorAll('[data-del]').forEach((b) => b.addEventListener('click', async (e) => {
    e.stopPropagation();
    LIB.crosshairs = (LIB.crosshairs || []).filter((x) => x.id !== b.dataset.del);
    await bridge.saveLibrary(LIB);
    renderXhPresets();
  }));
}

async function copyXh() {
  const code = buildCrosshair(XH);
  const ok = await copyText(code);
  toast(ok ? 'Crosshair code copied — paste it into Valorant.' : `Copy failed. Code: ${code}`, ok);
}

async function importXh() {
  const code = await askText({
    title: 'Import crosshair',
    label: 'Paste a Valorant crosshair code (it starts with 0;P)',
    ok: 'Import'
  });
  if (!code) return;
  const parsed = parseCrosshair(code);
  if (!parsed) { toast('That is not a valid crosshair code.'); return; }
  XH = parsed;
  renderCrosshairs();
  toast('Code imported.', true);
}

async function saveXh() {
  const name = await askText({
    title: 'Save crosshair',
    label: 'Name this crosshair',
    value: 'My crosshair',
    ok: 'Save'
  });
  if (!name) return;
  LIB.crosshairs = LIB.crosshairs || [];
  LIB.crosshairs.unshift({ id: 'xh-' + Date.now(), name: name.slice(0, 40), code: buildCrosshair(XH) });
  await bridge.saveLibrary(LIB);
  renderXhPresets();
  toast('Crosshair saved.', true);
}

/* ── lineups ───────────────────────────────── */
let LUF = { agent: 'all', map: 'all', side: 'all' };
const LU_SITES = ['A', 'B', 'C', 'Mid'];
const LU_UTIL = ['Smoke', 'Flash', 'Molotov', 'Recon', 'Wall', 'Post-plant', 'Retake', 'Other'];

function renderLineups() {
  const host = $('lineupList');
  if (!host) return;
  const agents = [...new Set((LIB.lineups || []).map((l) => l.agent).filter(Boolean))].sort();
  const maps = [...new Set((LIB.lineups || []).map((l) => l.map).filter(Boolean))].sort();

  $('lineupFilters').innerHTML = `
    <label class="field"><span>Agent</span><select id="luFAgent">
      <option value="all">All agents</option>
      ${agents.map((a) => `<option value="${esc(a)}" ${LUF.agent === a ? 'selected' : ''}>${esc(a)}</option>`).join('')}
    </select></label>
    <label class="field"><span>Map</span><select id="luFMap">
      <option value="all">All maps</option>
      ${maps.map((m) => `<option value="${esc(m)}" ${LUF.map === m ? 'selected' : ''}>${esc(m)}</option>`).join('')}
    </select></label>
    <label class="field"><span>Side</span><select id="luFSide">
      <option value="all">Both sides</option>
      <option value="attack" ${LUF.side === 'attack' ? 'selected' : ''}>Attack</option>
      <option value="defense" ${LUF.side === 'defense' ? 'selected' : ''}>Defence</option>
    </select></label>
    <p class="stat-hint">Lineups are stored in your local app data. Export them by copying the app's data file.</p>`;

  [['luFAgent', 'agent'], ['luFMap', 'map'], ['luFSide', 'side']].forEach(([id, key]) => {
    const el = $(id);
    if (el) el.addEventListener('change', () => { LUF[key] = el.value; renderLineups(); });
  });

  const rows = (LIB.lineups || []).filter((l) =>
    (LUF.agent === 'all' || l.agent === LUF.agent) &&
    (LUF.map === 'all' || l.map === LUF.map) &&
    (LUF.side === 'all' || l.side === LUF.side)
  );
  $('lineupSub').textContent = `${rows.length} of ${(LIB.lineups || []).length}`;

  if (!rows.length) {
    host.innerHTML = `<div class="rep-empty">No lineups yet. Add your first one — agent, map, site and where to stand.</div>`;
    return;
  }

  host.innerHTML = rows.map((l) => `
    <div class="lineup-item">
      <div class="lineup-top">
        <b>${esc(l.title || 'Untitled lineup')}</b>
        <span class="chip">${esc(l.agent || '—')}</span>
        <span class="chip">${esc(l.map || '—')}</span>
        ${l.site ? `<span class="chip">${esc(l.site)}</span>` : ''}
        ${l.side ? `<span class="chip">${esc(l.side === 'attack' ? 'ATK' : 'DEF')}</span>` : ''}
        ${l.util ? `<span class="chip">${esc(l.util)}</span>` : ''}
        <button class="lineup-del" data-del="${esc(l.id)}" title="Delete">×</button>
      </div>
      ${l.desc ? `<p>${esc(l.desc)}</p>` : ''}
      ${l.url ? `<a class="lineup-link" href="#" data-url="${esc(l.url)}">Open reference</a>` : ''}
    </div>`).join('');

  host.querySelectorAll('.lineup-del').forEach((b) => b.addEventListener('click', async () => {
    LIB.lineups = (LIB.lineups || []).filter((x) => x.id !== b.dataset.del);
    await bridge.saveLibrary(LIB);
    renderLineups();
    toast('Lineup removed.');
  }));
  host.querySelectorAll('[data-url]').forEach((a) => a.addEventListener('click', (e) => {
    e.preventDefault();
    bridge.openExternal(a.dataset.url);
  }));
}

function openLineupForm() {
  const agents = Object.values(state.assets.agents || {}).map((a) => a.n).sort();
  const maps = Object.values(state.assets.maps || {}).map((m) => m.n).filter(isTacticalMap).sort();
  const host = document.createElement('div');
  host.className = 'modal';
  host.innerHTML = `
    <div class="modal-card">
      <div class="modal-head"><h2>Add a lineup</h2><button class="modal-x" id="luClose">×</button></div>
      <div class="grid g-2" style="gap:12px">
        <label class="field"><span>Title</span><input type="text" id="luTitle" placeholder="A site post-plant smoke" maxlength="80"></label>
        <label class="field"><span>Reference URL (optional)</span><input type="text" id="luUrl" placeholder="https://…"></label>
        <label class="field"><span>Agent</span><select id="luAgent"><option value="">Any</option>${agents.map((a) => `<option>${esc(a)}</option>`).join('')}</select></label>
        <label class="field"><span>Map</span><select id="luMap"><option value="">Any</option>${maps.map((m) => `<option>${esc(m)}</option>`).join('')}</select></label>
        <label class="field"><span>Site</span><select id="luSite"><option value="">—</option>${LU_SITES.map((s) => `<option>${s}</option>`).join('')}</select></label>
        <label class="field"><span>Side</span><select id="luSide"><option value="">—</option><option value="attack">Attack</option><option value="defense">Defence</option></select></label>
        <label class="field"><span>Utility</span><select id="luUtil"><option value="">—</option>${LU_UTIL.map((u) => `<option>${u}</option>`).join('')}</select></label>
        <label class="field" style="grid-column:1/-1"><span>Notes</span><textarea id="luDesc" rows="3" placeholder="Stand here, aim at the corner, jump-throw."></textarea></label>
      </div>
      <div class="modal-actions">
        <button class="btn" id="luCancel">Cancel</button>
        <button class="btn primary" id="luSave">Save lineup</button>
      </div>
    </div>`;
  document.body.appendChild(host);
  const close = () => host.remove();
  host.querySelector('#luClose').addEventListener('click', close);
  host.querySelector('#luCancel').addEventListener('click', close);
  host.addEventListener('click', (e) => { if (e.target === host) close(); });
  host.querySelector('#luSave').addEventListener('click', async () => {
    const title = host.querySelector('#luTitle').value.trim();
    if (!title) { toast('Give the lineup a title.'); return; }
    LIB.lineups = LIB.lineups || [];
    LIB.lineups.unshift({
      id: 'lu-' + Date.now(),
      title,
      agent: host.querySelector('#luAgent').value,
      map: host.querySelector('#luMap').value,
      site: host.querySelector('#luSite').value,
      side: host.querySelector('#luSide').value,
      util: host.querySelector('#luUtil').value,
      url: host.querySelector('#luUrl').value.trim(),
      desc: host.querySelector('#luDesc').value.trim(),
      at: Date.now()
    });
    await bridge.saveLibrary(LIB);
    close();
    renderLineups();
    toast('Lineup saved.', true);
  });
}

/* ── database ──────────────────────────────── */
let DB_KIND = 'weapons';

function renderDatabase(kind) {
  if (kind) DB_KIND = kind;
  document.querySelectorAll('#dbTabs [data-db]').forEach((b) => b.classList.toggle('active', b.dataset.db === DB_KIND));
  const host = $('dbBody');
  if (!host) return;
  if (DB_KIND === 'agents') host.innerHTML = dbAgents();
  else if (DB_KIND === 'maps') host.innerHTML = dbMaps();
  else host.innerHTML = dbWeapons();
  host.querySelectorAll('[data-ext]').forEach((a) => a.addEventListener('click', (e) => {
    e.preventDefault();
    bridge.openExternal(a.dataset.ext);
  }));
}

function cost(n) {
  const v = Number(n) || 0;
  return v ? `${v}` : '—';
}

function dbWeapons() {
  const list = Object.values(state.assets.weapons || {})
    .filter((w) => w.cost > 0)
    .sort((a, b) => (a.cost || 0) - (b.cost || 0) || String(a.n).localeCompare(String(b.n)));
  return `<div class="db-grid">${list.map((w) => `
    <div class="db-card">
      <div class="db-top">
        ${w.i ? `<img src="${esc(w.i)}" alt="">` : ''}
        <div><b>${esc(w.n)}</b><span>${esc(w.cat || '')}</span></div>
        <div class="db-cost">${cost(w.cost)}</div>
      </div>
      <div class="db-stats">
        <span><i>Head</i><b>${w.head || '—'}</b></span>
        <span><i>Body</i><b>${w.body || '—'}</b></span>
        <span><i>Leg</i><b>${w.leg || '—'}</b></span>
        <span><i>Fire rate</i><b>${w.fire ? Number(w.fire).toFixed(2) : '—'}</b></span>
        <span><i>Magazine</i><b>${w.mag || '—'}</b></span>
        <span><i>Reload</i><b>${w.reload ? Number(w.reload).toFixed(2) + 's' : '—'}</b></span>
      </div>
    </div>`).join('')}</div>`;
}

function dbAgents() {
  const list = Object.values(state.assets.agents || {}).sort((a, b) => String(a.n).localeCompare(String(b.n)));
  return `<div class="db-grid">${list.map((a) => `
    <div class="db-card agent">
      <div class="db-top">
        ${a.i ? `<img src="${esc(a.i)}" alt="">` : ''}
        <div><b>${esc(a.n)}</b><span>${esc(a.r || 'Agent')}</span></div>
      </div>
      ${a.d ? `<p class="db-desc">${esc(a.d.slice(0, 150))}${a.d.length > 150 ? '…' : ''}</p>` : ''}
      <div class="db-abilities">
        ${(a.ab || []).map((ab) => `<div class="db-ab">
          ${ab.i ? `<img src="${esc(ab.i)}" alt="">` : ''}
          <div><b>${esc(ab.n)}</b><span>${esc(String(ab.d || '').slice(0, 90))}${String(ab.d || '').length > 90 ? '…' : ''}</span></div>
        </div>`).join('')}
      </div>
    </div>`).join('')}</div>`;
}

function dbMaps() {
  const list = Object.values(state.assets.maps || {}).filter((m) => isTacticalMap(m.n)).sort((a, b) => String(a.n).localeCompare(String(b.n)));
  return `<div class="db-grid">${list.map((m) => `
    <div class="db-card map">
      <div class="db-mapimg" style="background-image:url('${esc(m.s || m.l || '')}')"></div>
      <div class="db-mapinfo">
        <b>${esc(m.n)}</b>
        <div class="db-callouts">
          ${(m.co || []).map((c) => `<span class="chip sm" title="${esc(c.r)}">${esc(c.n)}</span>`).join('') || '<span class="stat-hint">No callouts in the API payload.</span>'}
        </div>
      </div>
    </div>`).join('')}</div>`;
}

/* ── boot ──────────────────────────────────── */
let LIB_READY = null;
async function loadLibrary() {
  if (LIB_READY) return LIB_READY;
  LIB_READY = bridge.getLibrary().then((lib) => {
    LIB = {
      crosshairs: (lib && lib.crosshairs) || [],
      lineups: (lib && lib.lineups) || []
    };
    return LIB;
  }).catch(() => {
    LIB = { crosshairs: [], lineups: [] };
    return LIB;
  });
  return LIB_READY;
}

function bindLibraryUI() {
  if (window.__libBound) return;
  window.__libBound = true;
  const add = $('btnAddLineup');
  if (add) add.addEventListener('click', openLineupForm);
  const copy = $('btnCopyXh');
  if (copy) copy.addEventListener('click', copyXh);
  const imp = $('btnImportXh');
  if (imp) imp.addEventListener('click', importXh);
  const save = $('btnSaveXh');
  if (save) save.addEventListener('click', saveXh);
  const tabs = $('dbTabs');
  if (tabs) tabs.querySelectorAll('[data-db]').forEach((b) => b.addEventListener('click', () => renderDatabase(b.dataset.db)));
}

(async function libBoot() {
  bindLibraryUI();
  await loadLibrary();
  bindLibraryUI();
})();
