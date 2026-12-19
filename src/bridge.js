'use strict';

const invoke = (cmd, args) => window.__TAURI__.core.invoke(cmd, args || {});
const listen = (event, cb) => window.__TAURI__.event.listen(event, (e) => cb(e.payload));

// Polling-based live data for both windows
let liveTimer = null;
function startLivePolling(cb, intervalMs) {
  if (liveTimer) clearInterval(liveTimer);
  const ms = Math.max(1000, intervalMs || 2000);
  let busy = false;
  const tick = async () => {
    if (busy) return;
    busy = true;
    try { const data = await invoke('get_live'); cb({ data, error: null, at: new Date().toISOString() }); }
    catch (e) { cb({ data: null, error: String(e), at: new Date().toISOString() }); }
    finally { busy = false; }
  };
  tick();
  liveTimer = setInterval(tick, ms);
}

window.bridge = {
  // settings
  getSettings: () => invoke('get_settings'),
  setSettings: (patch) => invoke('save_settings', { patch }),

  // matches
  getMatches: () => invoke('get_matches'),
  addMatch: (m) => invoke('add_match', { entry: m }),
  addMatches: async (list) => { for (const m of list) await invoke('add_match', { entry: m }); return list.length; },
  deleteMatch: (id) => invoke('delete_match', { id }),
  getLibrary: () => invoke('get_library'),
  saveLibrary: (library) => invoke('save_library', { library }),
  clearMatches: () => invoke('clear_matches'),

  // data
  exportData: async () => false,
  exportCSV: () => invoke('export_csv'),
  importData: async () => false,

  // tracker
  getProfile: () => invoke('get_profile'),
  getConnection: () => invoke('get_connection'),
  getHistory: (count) => invoke('get_history', { count: count || 20 }),
  getLive: () => invoke('get_live'),
  getMatchSummary: (id) => invoke('get_match_summary', { id }),
  getLastMatch: () => invoke('get_last_match'),
  resetSession: async () => true,
  getWeaponStats: (count) => invoke('get_weapon_stats', { count: count || 10 }),
  getBaselines: (count) => invoke('get_baselines', { count: count || 10 }),
  getAgentPicks: (map) => invoke('get_agent_picks', { map: map || '' }),
  getStreamStats: () => invoke('get_stream_stats'),
  getCareer: () => invoke('get_career'),
  getStore: () => invoke('get_store'),
  getLoadout: () => invoke('get_loadout'),
  getFriends: () => invoke('get_friends'),
  getLiveStats: (puuids) => invoke('get_live_stats', { puuids }),

  // multi-game hub
  detectGames: () => invoke('detect_games'),
  owSearch: (name) => invoke('ow_search', { name }),
  owProfile: (playerId) => invoke('ow_profile', { playerId }),
  fortniteProfile: (name, key) => invoke('fortnite_profile', { name, key }),
  fortniteShop: () => invoke('fortnite_shop'),
  r6Profile: (name, platform, key) => invoke('r6_profile', { name, platform, key }),
  cs2Profile: (steam, key) => invoke('cs2_profile', { steam, key }),
  dotaProfile: (account) => invoke('dota_profile', { account }),
  lolProfile: (leaguePath) => invoke('lol_profile', { leaguePath: leaguePath || null }),

  // discord rich presence
  discordConnect: () => invoke('discord_connect'),
  setPresence: (page, detail) => invoke('set_presence', { page, detail: detail || null }),
  clearPresence: () => invoke('clear_presence'),
  presenceStatus: () => invoke('presence_status'),

  // in-game layer
  showPostMatch: (id) => invoke('show_postmatch', { id }),
  pendingPostMatch: () => invoke('pending_postmatch'),
  openMatchInMain: (id) => invoke('open_match_in_main', { id }),
  startStream: () => invoke('show_stream'),
  stopStream: () => invoke('hide_stream'),

  // lookup (not implemented in Rust yet)
  lookupPlayer: async () => { throw new Error('Player lookup requires a Rust port of the HenrikDev client (not yet implemented).'); },

  // overlay
  getOverlayState: async () => {
    const s = await invoke('get_settings');
    return { running: true, clickThrough: s.overlayClickThrough !== false, opacity: s.overlayOpacity || 0.94, position: s.overlayPosition || { x: 24, y: 150 }, hasGame: false, error: null, columns: s.overlayColumns || { rank: true, level: true, winRate: true } };
  },
  setOverlayState: (p) => invoke('save_settings', { patch: p }),
  startOverlay: () => invoke('show_overlay'),
  stopOverlay: () => invoke('hide_overlay'),
  toggleOverlayLock: async () => true,
  demoOverlay: async () => true,
  overlayDrag: (d) => { /* handled by window dragging */ },

  // window
  minimizeWindow: () => invoke('minimize_window'),
  closeWindow: () => invoke('close_window'),
  toggleMaximizeWindow: () => invoke('toggle_maximize_window'),
  isWindowMaximized: () => invoke('is_window_maximized'),
  openExternal: (url) => invoke('open_external', { url }),

  // events (polling-based)
  onLive: (cb) => { startLivePolling(cb, 4000); return () => {}; },
  onOverlayState: (cb) => { /* no-op; state comes via getSettings */ }
};

// notify via Tauri notification plugin if available
window.bridge.notify = async (payload) => {
  try { await invoke('show_notification', { title: payload?.title || 'SPECTRE', body: payload?.body || '' }); } catch (e) {}
};

// expose as api too (legacy)
window.api = window.bridge;
