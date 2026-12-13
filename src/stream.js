'use strict';

const $ = (id) => document.getElementById(id);
const bridge = window.bridge;

let tiers = [];

fetch('assets.json')
  .then((r) => r.json())
  .then((a) => {
    tiers = (a && a.tiers) || [];
    refresh();
  })
  .catch(() => {});

function tierOf(id) {
  const t = tiers.find((x) => x.id === Number(id));
  if (!t || t.id <= 2) return { name: 'Unranked', small: null };
  return t;
}

function formPills(form) {
  const list = form || [];
  if (!list.length) return '<i>—</i>';
  return list.map((x) => `<i class="${x === 'W' ? 'w' : 'l'}">${x}</i>`).join('');
}

async function refresh() {
  try {
    const d = await bridge.getStreamStats();
    if (!d) return;
    const t = tierOf(d.tier);
    $('stIcon').innerHTML = t.small ? `<img src="${t.small}" alt="">` : '';
    $('stTier').textContent = d.tierName || t.name;
    const ch = Number(d.change) || 0;
    $('stRr').innerHTML = `${d.rr} RR${ch ? ` <b class="${ch < 0 ? 'down' : ''}">${ch > 0 ? '+' : ''}${ch}</b>` : ''}`;
    $('stForm').innerHTML = formPills(d.form);
    $('stWr').textContent = d.games ? `${d.winRate}%` : '—';
  } catch (e) {
    $('stTier').textContent = 'Valorant offline';
    $('stRr').textContent = '';
    $('stForm').innerHTML = '';
    $('stWr').textContent = '—';
  }
}

refresh();
setInterval(refresh, 20000);
