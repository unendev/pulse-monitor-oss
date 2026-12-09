// Pulse Monitor Companion - SS-ID Automatic JWT Sync Content Script
(function () {
  const SYNC_URL = 'http://127.0.0.1:3600/api/airport/auth-sync';
  let lastSyncedToken = '';

  async function checkAndSyncAuth() {
    try {
      const token = localStorage.getItem('pu:auth');
      if (!token || token === lastSyncedToken || token.length < 20) return;

      // Verify token is not expired before syncing
      const parts = token.split('.');
      if (parts.length === 3) {
        const payload = JSON.parse(atob(parts[1]));
        if (payload.exp && payload.exp * 1000 < Date.now()) {
          return; // Token already expired
        }
      }

      lastSyncedToken = token;
      await fetch(SYNC_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: 'ssid', apiAuth: token })
      });
      console.log('[Pulse Companion] ✅ SS-ID 鉴权令牌已自动同步至本地 Pulse Monitor');
    } catch (_) {}
  }

  checkAndSyncAuth();
  window.addEventListener('storage', checkAndSyncAuth);
  setInterval(checkAndSyncAuth, 4000);
})();
