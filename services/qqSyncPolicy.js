import fs from 'node:fs/promises';
let checking = false;
let bridgeBusyUntil = 0;
const BRIDGE_LEASE_MS = 7 * 60 * 1000;
export const isQQSyncRunning = () => bridgeBusyUntil > Date.now() || checking;
export function isDailyQQSyncDue(state, now = Date.now()) {
  const latest = Math.max(Date.parse(state.lastAttempt) || 0, Date.parse(state.lastSuccess) || 0);
  return now - latest >= 24 * 3600000;
}
// No retries during the daily cooldown, including transport failure. Health reads are cheap.
export async function checkDailyQQSync({ config, getLoad, isVideoBusy, fetcher = fetch, statePath = new URL('../data/qq-daily-sync-state.json', import.meta.url), now = Date.now() }) {
  if (checking || config.chatPulse?.enabled === false || config.chatPulse?.qq?.dailySync === false) return;
  checking = true;
  try {
    let state = {};
    try { state = JSON.parse(await fs.readFile(statePath, 'utf8')); } catch (error) { if (error.code !== 'ENOENT') throw error; }
    const url = `http://127.0.0.1:${config.chatPulse?.qq?.port || 36099}`;
    const response = await fetcher(`${url}/health`, { signal: AbortSignal.timeout(2000) });
    if (!response.ok) return;
    const health = await response.json();
    if (health.status !== 'online' || typeof health.is_syncing !== 'boolean') return;
    bridgeBusyUntil = health.is_syncing ? Date.now() + BRIDGE_LEASE_MS : 0;
    if (health.last_sync_iso && Date.parse(health.last_sync_iso) > (Date.parse(state.lastSuccess) || 0)) {
      state.lastSuccess = health.last_sync_iso;
      await fs.writeFile(statePath, JSON.stringify(state));
    }
    if (bridgeBusyUntil > Date.now() || !isDailyQQSyncDue(state, now) || isVideoBusy()) return;
    const load = await getLoad();
    if (!load.isAvailable || isVideoBusy()) return;
    state.lastAttempt = new Date(now).toISOString();
    await fs.writeFile(statePath, JSON.stringify(state));
    // A timeout can occur after the bridge accepted the job. Keep mining paused
    // until a subsequent health observation proves the worker is idle.
    bridgeBusyUntil = Date.now() + BRIDGE_LEASE_MS;
    const sync = await fetcher(`${url}/sync?force=0`, { method: 'POST', signal: AbortSignal.timeout(10000) });
    const result = await sync.json();
    state.lastResult = result.status || (sync.ok ? 'accepted' : 'error');
    bridgeBusyUntil = ['syncing', 'started', 'busy'].includes(result.status) ? Date.now() + BRIDGE_LEASE_MS : 0;
    await fs.writeFile(statePath, JSON.stringify(state));
    return state;
  } finally { checking = false; }
}
