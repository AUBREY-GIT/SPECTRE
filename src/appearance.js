'use strict';

/* ═══════════════════════════════════════════════════════════
   SPECTRE APPEARANCE
   Themes, layouts, and the top-right window controls.
   ═══════════════════════════════════════════════════════════ */

const THEMES = [
  { id: 'aba', name: 'ABA', preview: '#6ee7a0', bg: '#0b0c0b', panel: '#141815' },
  { id: 'spectre', name: 'Spectre', preview: '#ff5563', bg: '#0a0d12', panel: '#141922' },
  { id: 'frost', name: 'Frost', preview: '#8fd4ff', bg: '#080b12', panel: '#111724' },
  { id: 'ember', name: 'Ember', preview: '#ffb15c', bg: '#0d0a08', panel: '#1a1410' },
  { id: 'nebula', name: 'Nebula', preview: '#b28cff', bg: '#0a0813', panel: '#151126' }
];

const LAYOUTS = [
  { id: 'dock', name: 'Dock' },
  { id: 'rail', name: 'Icon rail' },
  { id: 'top', name: 'Top dock' },
  { id: 'compact', name: 'Compact' }
];

function currentTheme() {
  const t = state.settings && state.settings.theme;
  return THEMES.some((x) => x.id === t) ? t : 'aba';
}
function currentLayout() {
  const l = state.settings && state.settings.layout;
  return LAYOUTS.some((x) => x.id === l) ? l : 'dock';
}

function renderAppearancePickers() {
  const tp = document.getElementById('themePicker');
  if (tp) {
    tp.innerHTML = THEMES.map((t) => `<button class="theme-swatch" type="button" data-theme-choice="${t.id}">
      <span class="theme-dot" style="background: radial-gradient(circle at 30% 25%, ${t.preview}, ${t.panel} 74%)"></span>
      <span>${esc(t.name)}</span>
    </button>`).join('');
    tp.querySelectorAll('[data-theme-choice]').forEach((b) => b.addEventListener('click', async () => {
      const id = b.dataset.themeChoice;
      await saveSettings({ theme: id });
      const t = THEMES.find((x) => x.id === id);
      toast(`${t ? t.name : id} theme applied.`, true);
    }));
  }
  const lp = document.getElementById('layoutPicker');
  if (lp) {
    lp.innerHTML = LAYOUTS.map((l) => `<button class="layout-swatch" type="button" data-layout-choice="${l.id}">
      <span class="layout-mini" data-layout="${l.id}"><i></i><i></i></span>
      <span>${esc(l.name)}</span>
    </button>`).join('');
    lp.querySelectorAll('[data-layout-choice]').forEach((b) => b.addEventListener('click', async () => {
      const id = b.dataset.layoutChoice;
      await saveSettings({ layout: id });
      const l = LAYOUTS.find((x) => x.id === id);
      toast(`${l ? l.name : id} layout applied.`, true);
    }));
  }
}

function applyAppearance() {
  const theme = currentTheme();
  const layout = currentLayout();
  document.body.dataset.theme = theme;
  document.body.dataset.layout = layout;
  document.querySelectorAll('[data-theme-choice]').forEach((b) => b.classList.toggle('on', b.dataset.themeChoice === theme));
  document.querySelectorAll('[data-layout-choice]').forEach((b) => b.classList.toggle('on', b.dataset.layoutChoice === layout));
  // nav buttons get tooltips for the icon-rail layout
  document.querySelectorAll('.nav-item').forEach((b) => {
    if (!b.title) b.title = b.textContent.trim();
  });
}

/* ── window controls ─────────────────────────── */
function updateWinMaxIcon() {
  const icon = document.getElementById('winMaxIcon');
  const btn = document.getElementById('winMax');
  if (!icon || !btn || !bridge.isWindowMaximized) return;
  bridge.isWindowMaximized().then((max) => {
    btn.title = max ? 'Restore' : 'Maximize';
    btn.setAttribute('aria-label', btn.title);
    icon.innerHTML = max
      ? '<rect x="7" y="9" width="10" height="10" rx="1.8"/><path d="M9.5 6.5H16a1.5 1.5 0 0 1 1.5 1.5v6.5"/>'
      : '<rect x="6" y="6" width="12" height="12" rx="2"/>';
  }).catch(() => {});
}

function initWindowControls() {
  const min = document.getElementById('winMin');
  const max = document.getElementById('winMax');
  const close = document.getElementById('winClose');
  if (!min || !max || !close) return;
  min.addEventListener('click', () => { if (bridge.minimizeWindow) bridge.minimizeWindow().catch(() => {}); });
  max.addEventListener('click', () => {
    if (!bridge.toggleMaximizeWindow) return;
    bridge.toggleMaximizeWindow().then(() => setTimeout(updateWinMaxIcon, 90)).catch(() => {});
  });
  close.addEventListener('click', () => { if (bridge.closeWindow) bridge.closeWindow().catch(() => {}); });
  let t = null;
  window.addEventListener('resize', () => {
    clearTimeout(t);
    t = setTimeout(updateWinMaxIcon, 180);
  });
  updateWinMaxIcon();
}

renderAppearancePickers();
initWindowControls();
applyAppearance();
