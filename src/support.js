'use strict';

/* ─────────────────────────────────────────────────────────────
   SPECTRE · support & Pro
   Drop your own links in SUPPORT. Anything left empty shows a
   reminder toast instead of opening a dead page.
   ───────────────────────────────────────────────────────────── */
const SUPPORT = {
  pro:     'https://ko-fi.com/nyllo',   // swap for the Ko-fi shop product once it exists
  kofi:    'https://ko-fi.com/nyllo',
  discord: 'https://discord.gg/nyllism',
  site:    ''
};

const HIDDEN_KEY = 'spectre.support.hidden';

const SUPPORT_HINTS = {
  pro:      'Pro checkout is not live yet — add your Gumroad / Lemon Squeezy link in src/support.js.',
  checkout: 'Pro checkout is not live yet — add your Gumroad / Lemon Squeezy link in src/support.js.',
  kofi:     'Add your Ko-fi link in src/support.js to turn this on.',
  discord:  'Add your Discord invite in src/support.js to turn this on.',
  site:     'Add your website URL in src/support.js to turn this on.'
};

function supportUrl(kind) {
  const url = SUPPORT[kind];
  return typeof url === 'string' && /^https?:\/\//i.test(url) ? url : '';
}

function supportSay(message, ok) {
  if (typeof toast === 'function') toast(message, Boolean(ok));
  else console.warn('[SPECTRE support] ' + message);
}

function supportOpen(kind) {
  const url = supportUrl(kind);
  if (!url) {
    supportSay(SUPPORT_HINTS[kind] || 'That link is not configured yet.', false);
    return false;
  }
  try {
    window.bridge.openExternal(url);
    return true;
  } catch (err) {
    supportSay('Could not open your browser.', false);
    return false;
  }
}

/* ── Pro modal ─────────────────────────────────────────────── */
let supportReturnFocus = null;

function proModal() {
  return document.getElementById('proModal');
}

function openPro() {
  const modal = proModal();
  if (!modal || !modal.hidden) return;
  supportReturnFocus = document.activeElement;
  modal.hidden = false;
  const first = modal.querySelector('.modal-foot .btn.primary');
  if (first) first.focus();
}

function closePro() {
  const modal = proModal();
  if (!modal || modal.hidden) return;
  modal.hidden = true;
  if (supportReturnFocus && supportReturnFocus.focus) supportReturnFocus.focus();
  supportReturnFocus = null;
}

/* ── sidebar card ──────────────────────────────────────────── */
function hideSupportCard() {
  const card = document.getElementById('supportCard');
  if (card) card.hidden = true;
  try { localStorage.setItem(HIDDEN_KEY, '1'); } catch (err) {}
  supportSay('Hidden. You can still support SPECTRE from Settings.', true);
}

function restoreSupportCard() {
  const card = document.getElementById('supportCard');
  if (!card) return;
  let hidden = false;
  try { hidden = localStorage.getItem(HIDDEN_KEY) === '1'; } catch (err) {}
  card.hidden = hidden;
}

/* ── wiring ────────────────────────────────────────────────── */
function markUnconfigured() {
  document.querySelectorAll('[data-support]').forEach((el) => {
    const kind = el.dataset.support;
    if (kind === 'pro' || supportUrl(kind)) return;
    el.classList.add('is-soon');
    el.title = el.title || SUPPORT_HINTS[kind] || 'Not configured yet';
  });
}

document.addEventListener('click', (event) => {
  const closeHit = event.target.closest('[data-support-close]');
  if (closeHit) {
    event.preventDefault();
    closePro();
    return;
  }

  const trigger = event.target.closest('[data-support]');
  if (!trigger) return;
  event.preventDefault();

  const kind = trigger.dataset.support;
  if (kind === 'pro') openPro();
  else if (kind === 'checkout') supportOpen('checkout');
  else supportOpen(kind);
});

document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape') closePro();
});

const supportHideBtn = document.getElementById('supportHide');
if (supportHideBtn) supportHideBtn.addEventListener('click', hideSupportCard);

restoreSupportCard();
markUnconfigured();
