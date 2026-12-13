#!/usr/bin/env node
'use strict';

/*
 * SPECTRE licence tool
 * --------------------
 * Signs offline licence keys with an Ed25519 keypair.
 *
 *   node tools/licence.js init                     create tools/licence-secret.json (once)
 *   node tools/licence.js pubkey                   print the public key for src/licence.js
 *   node tools/licence.js mint --email a@b.c       make a key for a buyer
 *   node tools/licence.js mint --email a@b.c --days 365 --note "Discord name"
 *   node tools/licence.js verify SPX1.xxxx.yyyy    check a key
 *
 * The secret file must never ship with the app or land in git.
 * Keys look like: SPX1.<payload>.<signature>
 */

const fs = require('fs');
const path = require('path');
const nacl = require('../src/vendor/tweetnacl.js');

const SECRET_FILE = path.join(__dirname, 'licence-secret.json');
const PREFIX = 'SPX1';

function b64url(buf) {
  return Buffer.from(buf).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function unb64url(str) {
  const s = str.replace(/-/g, '+').replace(/_/g, '/');
  return Buffer.from(s + '='.repeat((4 - (s.length % 4)) % 4), 'base64');
}

function readSecret() {
  if (!fs.existsSync(SECRET_FILE)) {
    console.error('No keypair yet. Run: node tools/licence.js init');
    process.exit(1);
  }
  const raw = JSON.parse(fs.readFileSync(SECRET_FILE, 'utf8'));
  return {
    publicKey: unb64url(raw.publicKey),
    secretKey: new Uint8Array(Buffer.from(raw.secretKey, 'base64'))
  };
}

function sign(payload) {
  const { secretKey } = readSecret();
  const body = PREFIX + '.' + b64url(JSON.stringify(payload));
  const sig = nacl.sign.detached(Buffer.from(body, 'utf8'), secretKey);
  return body + '.' + b64url(sig);
}

function parse(key) {
  const parts = String(key).trim().split('.');
  if (parts.length !== 3 || parts[0] !== PREFIX) return { ok: false, reason: 'Not a SPECTRE licence key.' };
  let payload;
  try {
    payload = JSON.parse(unb64url(parts[1]).toString('utf8'));
  } catch (err) {
    return { ok: false, reason: 'The key payload is corrupted.' };
  }
  return { ok: true, body: parts[0] + '.' + parts[1], sig: unb64url(parts[2]), payload };
}

function verify(key) {
  const parsed = parse(key);
  if (!parsed.ok) return parsed;
  const { publicKey } = readSecret();
  const good = nacl.sign.detached.verify(Buffer.from(parsed.body, 'utf8'), new Uint8Array(parsed.sig), publicKey);
  if (!good) return { ok: false, reason: 'Signature does not match this keypair.' };
  const now = Math.floor(Date.now() / 1000);
  if (parsed.payload.exp && parsed.payload.exp < now) {
    return { ok: false, reason: 'This key expired on ' + new Date(parsed.payload.exp * 1000).toISOString().slice(0, 10) + '.' };
  }
  return { ok: true, payload: parsed.payload };
}

/* ── commands ─────────────────────────────────────────────── */
const argv = process.argv.slice(2);
const cmd = argv[0];

function flag(name) {
  const i = argv.indexOf('--' + name);
  return i === -1 ? null : argv[i + 1] || true;
}

function init() {
  if (fs.existsSync(SECRET_FILE) && !argv.includes('--force')) {
    console.error('A keypair already exists. Refusing to overwrite it (use --force to destroy the old one).');
    process.exit(1);
  }
  const kp = nacl.sign.keyPair();
  const out = {
    publicKey: b64url(kp.publicKey),
    secretKey: Buffer.from(kp.secretKey).toString('base64'),
    createdAt: new Date().toISOString()
  };
  fs.writeFileSync(SECRET_FILE, JSON.stringify(out, null, 2));
  console.log('');
  console.log('  Keypair created: tools/licence-secret.json');
  console.log('  Keep it out of git and out of the installer.');
  console.log('');
  console.log('  Paste this into src/licence.js:');
  console.log('');
  console.log('    const LICENCE_PUBLIC_KEY = \'' + out.publicKey + '\';');
  console.log('');
}

function pubkey() {
  console.log(b64url(readSecret().publicKey));
}

function mint() {
  const email = flag('email');
  if (!email || email === true) {
    console.error('Usage: node tools/licence.js mint --email buyer@example.com [--days 365] [--note "name"]');
    process.exit(1);
  }
  const days = Number(flag('days') || 0);
  const now = Math.floor(Date.now() / 1000);
  const payload = {
    v: 1,
    tier: 'pro',
    email: String(email),
    iat: now,
    exp: days > 0 ? now + days * 86400 : 0,
    note: flag('note') ? String(flag('note')) : ''
  };
  const key = sign(payload);
  const expires = payload.exp ? new Date(payload.exp * 1000).toISOString().slice(0, 10) : 'never';

  console.log('');
  console.log('  Licence for ' + payload.email);
  console.log('  Expires:   ' + expires);
  console.log('');
  console.log('  ' + key);
  console.log('');
  console.log('  Message to send:');
  console.log('  ────────────────────────────────────────────');
  console.log('  Thanks for supporting SPECTRE!');
  console.log('  Open SPECTRE → Support & Pro → Enter key, and paste this:');
  console.log('');
  console.log('  ' + key);
  console.log('');
  console.log('  Keep it — it unlocks Pro on any PC you use.');
  console.log('  ────────────────────────────────────────────');
  console.log('');
}

function showVerify() {
  const key = argv[1];
  if (!key) {
    console.error('Usage: node tools/licence.js verify SPX1.payload.signature');
    process.exit(1);
  }
  const res = verify(key);
  if (!res.ok) {
    console.log('INVALID — ' + res.reason);
    process.exit(1);
  }
  console.log('VALID');
  console.log('  email: ' + res.payload.email);
  console.log('  tier:  ' + res.payload.tier);
  console.log('  exp:   ' + (res.payload.exp ? new Date(res.payload.exp * 1000).toISOString() : 'never'));
}

switch (cmd) {
  case 'init': init(); break;
  case 'pubkey': pubkey(); break;
  case 'mint': mint(); break;
  case 'verify': showVerify(); break;
  default:
    console.log('Commands: init | pubkey | mint --email <address> [--days N] [--note "x"] | verify <key>');
}
