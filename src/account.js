'use strict';
/* ═══════════════════════════════════════════════════════════════════════
   ACCOUNT — store, loadout, friends, premier
   Data comes from the Riot client signed in on this PC.
   ═══════════════════════════════════════════════════════════════════════ */

let ACC = { tab: 'store', store: null, loadout: null, friends: null, busy: false, error: '' };
let SKIN_INDEX = null;

function skinIndex() {
  if (SKIN_INDEX) return SKIN_INDEX;
  SKIN_INDEX = {};
  for (const [uuid, s] of Object.entries(state.assets.skins || {})) {
    SKIN_INDEX[uuid.toLowerCase()] = s;
    (s.l || []).forEach((l) => { SKIN_INDEX[String(l).toLowerCase()] = s; });
    (s.c || []).forEach((c) => { SKIN_INDEX[String(c).toLowerCase()] = s; });
  }
  return SKIN_INDEX;
}

function skinOf(id) {
  if (!id) return null;
  return skinIndex()[String(id).toLowerCase()] || null;
}

function assetOf(id) {
  if (!id) return null;
  const s = skinOf(id);
  if (s) return s;
  const cards = state.assets.cards || {};
  if (cards[id]) return { n: cards[id].n, i: cards[id].i };
  const sprays = state.assets.sprays || {};
  if (sprays[id]) return { n: sprays[id].n, i: sprays[id].i };
  const buddies = state.assets.buddies || {};
  if (buddies[id]) return { n: buddies[id].n, i: buddies[id].i };
  const bundles = state.assets.bundles || {};
  if (bundles[id]) return { n: bundles[id].n, i: bundles[id].i };
  const titles = state.assets.titles || {};
  if (titles[id]) return { n: titles[id], i: '' };
  return null;
}

function skinCard(id, price, extra) {
  const s = assetOf(id);
  return `<div class="store-item">
    <div class="store-art">${s && s.i ? `<img src="${esc(s.i)}" alt="">` : '<span class="store-empty">?</span>'}</div>
    <div class="store-meta">
      <b>${esc(s ? s.n : 'Unknown item')}</b>
      ${extra ? `<span>${esc(extra)}</span>` : ''}
    </div>
    ${price != null ? `<div class="store-price">${price.toLocaleString()} <i>VP</i></div>` : ''}
  </div>`;
}

function fmtTime(sec) {
  const s = Math.max(0, Number(sec) || 0);
  const d = Math.floor(s / 86400);
  const h = Math.floor((s % 86400) / 3600);
  const m = Math.floor((s % 3600) / 60);
  if (d > 0) return `${d}d ${h}h`;
  if (h > 0) return `${h}h ${m}m`;
  return `${m}m`;
}

function loadingCard(text) {
  return `<div class="card" style="padding:48px;text-align:center;color:var(--muted);font-size:12.5px">${esc(text)}</div>`;
}

function drawAccountLogin() {
  const host = $('accountLogin');
  if (!host) return;
  const p = state.profile;
  const live = p && !p.offline;
  if (live) {
    const t = tierOf((p.rank || {}).tier);
    host.innerHTML = `<div class="card acc-login">
      <div class="acc-avatar">${esc((p.name || '?').charAt(0))}</div>
      <div class="acc-who">
        <b>${esc(p.name || 'Player')}#${esc(p.tag || '')}</b>
        <span>Signed in through the Riot Client · ${esc(t.name)} · ${(p.rank || {}).rr || 0} RR</span>
      </div>
      <div class="acc-actions">
        <button class="btn sm" id="accManage">Manage in Riot Client</button>
      </div>
    </div>`;
    const b = $('accManage');
    if (b) b.addEventListener('click', () => bridge.openExternal('riotclient://'));
  } else {
    host.innerHTML = `<div class="card acc-login">
      <div class="acc-avatar off">?</div>
      <div class="acc-who">
        <b>Not signed in</b>
        <span>Open the Riot Client, sign in, then press Refresh. Your password never touches this app.</span>
      </div>
      <div class="acc-actions">
        <button class="btn primary sm" id="accOpen">Open Riot Client</button>
      </div>
    </div>`;
    const b = $('accOpen');
    if (b) b.addEventListener('click', () => bridge.openExternal('riotclient://'));
  }
}

function renderAccount(force) {
  const host = $('accountBody');
  if (!host) return;
  if (force) {
    ACC.store = ACC.loadout = ACC.friends = null;
    ACC.error = '';
  }
  drawAccountLogin();

  const tabs = $('accountTabs');
  if (tabs && !tabs.__bound) {
    tabs.__bound = true;
    tabs.querySelectorAll('[data-acc]').forEach((b) => b.addEventListener('click', () => {
      ACC.tab = b.dataset.acc;
      tabs.querySelectorAll('[data-acc]').forEach((x) => x.classList.toggle('active', x === b));
      drawAccountTab();
    }));
  }
  if (tabs) tabs.querySelectorAll('[data-acc]').forEach((b) => b.classList.toggle('active', b.dataset.acc === ACC.tab));

  const btn = $('btnAccountRefresh');
  if (btn && !btn.__bound) {
    btn.__bound = true;
    btn.addEventListener('click', () => renderAccount(true));
  }

  drawAccountTab();
}

function drawAccountTab() {
  const host = $('accountBody');
  if (!host) return;
  if (ACC.error) {
    host.innerHTML = `<div class="card" style="padding:40px;text-align:center;color:var(--muted)">${esc(ACC.error)}<br><br><button class="btn sm" id="accRetry">Try again</button></div>`;
    const r = $('accRetry');
    if (r) r.addEventListener('click', () => renderAccount(true));
    return;
  }
  if (ACC.tab === 'store') {
    if (!ACC.store) { host.innerHTML = loadingCard('Reading your store…'); fetchAccount('store'); return; }
    host.innerHTML = storeHTML(ACC.store);
  } else if (ACC.tab === 'loadout') {
    if (!ACC.loadout) { host.innerHTML = loadingCard('Reading your loadout…'); fetchAccount('loadout'); return; }
    host.innerHTML = loadoutHTML(ACC.loadout);
  } else if (ACC.tab === 'friends') {
    if (!ACC.friends) { host.innerHTML = loadingCard('Reading your friends…'); fetchAccount('friends'); return; }
    host.innerHTML = friendsHTML(ACC.friends);
  } else {
    host.innerHTML = premierHTML();
  }
}

async function fetchAccount(kind) {
  if (ACC.busy) return;
  ACC.busy = true;
  try {
    if (kind === 'store') ACC.store = await bridge.getStore();
    if (kind === 'loadout') ACC.loadout = await bridge.getLoadout();
    if (kind === 'friends') ACC.friends = await bridge.getFriends();
  } catch (e) {
    ACC.error = `Could not read your ${kind}: ${e.message || e}`;
  }
  ACC.busy = false;
  drawAccountTab();
}

function storeHTML(s) {
  const daily = (s.daily || []).map((d) => skinCard(d.itemId, d.price)).join('');
  const f = s.featured;
  let featured = '';
  if (f && f.bundleId) {
    const b = (state.assets.bundles || {})[f.bundleId] || null;
    const items = (f.items || []).slice(0, 8).map((i) => skinCard(i.itemId, null)).join('');
    const disc = Math.round((Number(f.discount) || 0) * 100);
    featured = `<div class="card store-featured">
      <div class="store-featured-head">
        <div class="store-featured-art">${b && b.i ? `<img src="${esc(b.i)}" alt="">` : ''}</div>
        <div class="store-featured-copy">
          <span class="store-kicker">Featured bundle</span>
          <h2>${esc(b ? b.n : 'Bundle')}</h2>
          <div class="store-featured-meta">
            ${disc ? `<span class="badge win">${disc}% off</span>` : ''}
            <span>${(f.discounted || 0).toLocaleString()} VP${f.base && f.base !== f.discounted ? ` <s>${f.base.toLocaleString()}</s>` : ''}</span>
            ${f.remaining ? `<span class="badge">${fmtTime(f.remaining)} left</span>` : ''}
          </div>
        </div>
      </div>
      <div class="store-grid">${items}</div>
    </div>`;
  }
  return `${featured}
    <div class="card" style="margin-top:16px">
      <div class="card-head"><h2>Daily offers</h2><span class="sub">${s.dailyRemaining ? `resets in ${fmtTime(s.dailyRemaining)}` : 'today'}</span></div>
      <div class="store-grid">${daily || '<div class="rep-empty">No daily offers returned.</div>'}</div>
    </div>
    <p class="stat-hint" style="margin-top:12px">Prices are VP. The store is read-only — purchases still happen in Valorant.</p>`;
}

function loadoutHTML(l) {
  const id = l.identity || {};
  const card = (state.assets.cards || {})[id.cardId] || null;
  const title = (state.assets.titles || {})[id.titleId] || '';
  const guns = (l.guns || []).map((g) => {
    const w = (state.assets.weapons || {})[g.weaponId] || null;
    const s = skinOf(g.skinId);
    const charm = (state.assets.buddies || {})[g.charmId] || null;
    const skinName = !g.skinId || /^0{8}-/.test(g.skinId) ? 'Default' : (s ? s.n : 'Unknown skin');
    return `<div class="loadout-gun">
      <div class="loadout-weapon">${w && w.i ? `<img src="${esc(w.i)}" alt="">` : ''}<span>${esc(w ? w.n : 'Weapon')}</span></div>
      <div class="loadout-skin">
        ${s && s.i ? `<img src="${esc(s.i)}" alt="">` : '<span class="store-empty">?</span>'}
        <div><b>${esc(skinName)}</b>${charm ? `<span>${esc(charm.n)}</span>` : ''}</div>
      </div>
    </div>`;
  }).join('');

  return `<div class="card acc-identity">
    <div class="acc-cardart" style="background-image:url('${esc(card && (card.w || card.i) || '')}')"></div>
    <div class="acc-id-copy">
      <span class="store-kicker">Player card</span>
      <h2>${esc(card ? card.n : 'Player card')}</h2>
      <p>${title ? `Title: ${esc(title)}` : 'No title equipped'}</p>
    </div>
  </div>
  <div class="card" style="margin-top:16px">
    <div class="card-head"><h2>Equipped skins</h2><span class="sub">${(l.guns || []).length} weapons</span></div>
    <div class="loadout-grid">${guns || '<div class="rep-empty">No loadout returned.</div>'}</div>
  </div>
  <p class="stat-hint" style="margin-top:12px">Equipped items only — the client does not expose your full owned collection.</p>`;
}

function friendsHTML(f) {
  const list = (f.friends || []).slice().sort((a, b) => (b.online ? 1 : 0) - (a.online ? 1 : 0) || String(a.name).localeCompare(String(b.name)));
  const online = list.filter((x) => x.online).length;
  return `<div class="card">
    <div class="card-head"><h2>Friends</h2><span class="sub">${online} online · ${list.length} total</span></div>
    <div class="friends-grid">
      ${list.map((x) => `<div class="friend-row ${x.online ? 'on' : ''}">
        <span class="friend-dot"></span>
        <div class="friend-id">
          <b>${esc(x.riotId || x.name || 'Friend')}</b>
          <span>${esc(x.online ? (x.availability || 'Online') : (x.note || 'Offline'))}</span>
        </div>
      </div>`).join('') || '<div class="rep-empty">No friends returned.</div>'}
    </div>
  </div>`;
}

function premierHTML() {
  return `<div class="card" style="padding:34px">
    <span class="store-kicker">Premier</span>
    <h2 style="font-size:20px;font-weight:800;margin-top:6px">Premier needs a Riot Sign-On login</h2>
    <p style="font-size:12.5px;color:var(--text-2);line-height:1.7;margin-top:10px;max-width:640px">
      Premier standings are only available through Riot's official API with Riot Sign-On — the OAuth flow Valpaw uses.
      That requires a registered Riot application and a server to hold the token. The local client on this PC does not expose Premier.
    </p>
    <div style="display:flex;gap:9px;flex-wrap:wrap;margin-top:16px">
      <button class="btn" id="accPremierWeb">Premier on Tracker.gg</button>
    </div>
  </div>`;
}

/* premier button is bound after render */
document.addEventListener('click', (e) => {
  if (e.target && e.target.id === 'accPremierWeb') {
    bridge.openExternal('https://tracker.gg/valorant/premier');
  }
});
