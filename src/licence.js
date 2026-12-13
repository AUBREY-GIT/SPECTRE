'use strict';

/* ─────────────────────────────────────────────────────────────
   SPECTRE · offline licence
   Licence keys are Ed25519-signed and verified locally. Nothing
   is sent anywhere; the public key below can only check keys,
   never create them. Mint keys with tools/licence.js.
   ───────────────────────────────────────────────────────────── */
const LICENCE_PUBLIC_KEY = 'SEe9Y_UYDJVYSw0c0ABXuAZDMZnlmUYLupUzWSLtVuo';
const LICENCE_FIELD = 'licence';
const LICENCE_PREFIX = 'SPX1';
const PRO_THEMES = ['mono', 'gold'];

const licenceState = { key: '', payload: null, pro: false };
let licenceReady = null;

const licenceBridge = () => window.bridge || window.api;

function licenceSay(message, ok) {
  if (typeof toast === 'function') toast(message, Boolean(ok));
  else console.warn('[SPECTRE licence] ' + message);
}

function licenceDecode(value) {
  const s = String(value).replace(/-/g, '+').replace(/_/g, '/');
  const pad = s.length % 4 ? '='.repeat(4 - (s.length % 4)) : '';
  const bin = atob(s + pad);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) out[i] = bin.charCodeAt(i);
  return out;
}

function licenceVerify(raw) {
  const key = String(raw || '').trim();
  if (!key) return { ok: false, reason: 'No key entered.' };

  const parts = key.split('.');
  if (parts.length !== 3 || parts[0] !== LICENCE_PREFIX) {
    return { ok: false, reason: 'That does not look like a SPECTRE licence key.' };
  }
  if (!window.nacl || !window.nacl.sign) {
    return { ok: false, reason: 'Licence checker failed to load.' };
  }

  let payload;
  try {
    payload = JSON.parse(new TextDecoder().decode(licenceDecode(parts[1])));
  } catch (err) {
    return { ok: false, reason: 'The key payload is corrupted.' };
  }

  let signature;
  try {
    signature = licenceDecode(parts[2]);
  } catch (err) {
    return { ok: false, reason: 'The key signature is corrupted.' };
  }

  const body = new TextEncoder().encode(parts[0] + '.' + parts[1]);
  const valid = window.nacl.sign.detached.verify(body, signature, licenceDecode(LICENCE_PUBLIC_KEY));
  if (!valid) return { ok: false, reason: 'This key is not valid for SPECTRE.' };
  if (payload.v !== 1) return { ok: false, reason: 'This key uses an unsupported version.' };
  if (payload.exp && payload.exp * 1000 < Date.now()) {
    return { ok: false, reason: 'This key expired on ' + new Date(payload.exp * 1000).toLocaleDateString() + '.' };
  }
  if (payload.tier !== 'pro') return { ok: false, reason: 'This key is not a Pro licence.' };

  return { ok: true, payload };
}

function licenceRender() {
  const pro = licenceState.pro;
  const payload = licenceState.payload || {};

  document.body.classList.toggle('is-pro', pro);

  const state = document.getElementById('licenceState');
  if (state) {
    state.textContent = pro ? 'Pro · ' + (payload.email || 'licensed') : 'Free';
    state.classList.toggle('on', pro);
  }

  const clear = document.getElementById('licenceClear');
  if (clear) clear.hidden = !pro;

  const form = document.getElementById('licenceForm');
  if (form && pro) form.hidden = true;

  const toggle = document.getElementById('licenceToggle');
  if (toggle) toggle.textContent = pro ? 'Change key' : 'Enter key';

  const checkout = document.querySelector('.pro-card [data-support="checkout"]');
  if (checkout) checkout.hidden = pro;

  const note = document.getElementById('licenceProNote');
  if (note) {
    note.hidden = !pro;
    if (pro) {
      note.textContent = 'Pro is active on this PC' + (payload.email ? ' — ' + payload.email : '') +
        (payload.exp ? ', valid until ' + new Date(payload.exp * 1000).toLocaleDateString() : ', lifetime licence') + '.';
    }
  }

  const value = document.getElementById('licenceValue');
  if (value) value.textContent = pro ? 'Pro' : 'Free';

  renderThemeAccess();

  document.dispatchEvent(new CustomEvent('spectre:licence', { detail: { pro, payload } }));
}

function applyLicence(raw) {
  const result = licenceVerify(raw);
  if (!result.ok) {
    licenceState.key = '';
    licenceState.payload = null;
    licenceState.pro = false;
    licenceRender();
    return result;
  }
  licenceState.key = String(raw).trim();
  licenceState.payload = result.payload;
  licenceState.pro = true;
  licenceRender();
  return result;
}

async function activateLicence(raw) {
  const result = licenceVerify(raw);
  if (!result.ok) {
    licenceSay(result.reason, false);
    return result;
  }
  const api = licenceBridge();
  try {
    if (api && api.setSettings) await api.setSettings({ [LICENCE_FIELD]: String(raw).trim() });
  } catch (err) {
    licenceSay('Could not save the licence to disk.', false);
    return { ok: false, reason: 'save-failed' };
  }
  applyLicence(raw);
  licenceSay('Pro activated — thank you.', true);
  const input = document.getElementById('licenceInput');
  if (input) input.value = '';
  return result;
}

async function clearLicence() {
  const api = licenceBridge();
  try {
    if (api && api.setSettings) await api.setSettings({ [LICENCE_FIELD]: '' });
  } catch (err) {}
  applyLicence('');
  licenceSay('Licence removed from this PC.', true);
}

function renderThemeAccess() {
  const select = document.getElementById('setOverlayTheme');
  if (!select) return;
  [...select.options].forEach((option) => {
    const locked = option.dataset.pro === '1' && !licenceState.pro;
    option.disabled = locked;
    option.textContent = option.textContent.replace(/ · Pro$/, '') + (option.dataset.pro === '1' ? ' · Pro' : '');
  });
  if (select.selectedOptions[0] && select.selectedOptions[0].disabled) select.value = 'spectre';
}

function bindLicenceUi() {
  const toggle = document.getElementById('licenceToggle');
  const form = document.getElementById('licenceForm');
  const input = document.getElementById('licenceInput');
  const apply = document.getElementById('licenceApply');
  const clear = document.getElementById('licenceClear');
  const select = document.getElementById('setOverlayTheme');

  if (toggle && form) {
    toggle.addEventListener('click', () => {
      form.hidden = !form.hidden;
      if (!form.hidden && input) input.focus();
    });
  }

  if (apply) apply.addEventListener('click', () => activateLicence(input ? input.value : ''));

  if (input) {
    input.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') {
        event.preventDefault();
        activateLicence(input.value);
      }
    });
  }

  if (clear) clear.addEventListener('click', clearLicence);

  if (select) {
    select.addEventListener('change', () => {
      const option = select.selectedOptions[0];
      if (option && option.dataset.pro === '1' && !licenceState.pro) {
        select.value = 'spectre';
        licenceSay('That theme is part of Pro.', false);
        if (typeof openPro === 'function') openPro();
        return;
      }
      const api = licenceBridge();
      if (api && api.setSettings) api.setSettings({ overlayTheme: select.value }).catch(() => {});
    });
  }
}

async function loadLicence() {
  const api = licenceBridge();
  let stored = '';
  try {
    if (api && api.getSettings) {
      const settings = await api.getSettings();
      stored = settings && settings[LICENCE_FIELD] ? settings[LICENCE_FIELD] : '';
    }
  } catch (err) {}
  applyLicence(stored);
  return licenceState;
}

window.SPECTRE_LICENCE = {
  verify: licenceVerify,
  activate: activateLicence,
  deactivate: clearLicence,
  isPro: () => licenceState.pro,
  payload: () => licenceState.payload,
  ready: () => licenceReady
};

bindLicenceUi();
licenceReady = loadLicence();
