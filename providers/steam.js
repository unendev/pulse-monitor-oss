import { ProxyAgent, fetch as undiciFetch } from 'undici';

/**
 * Steam Workshop Details Provider
 */
export async function fetchSteamWorkshopMetrics(items, proxyUrl = null) {
  if (!items || items.length === 0) return [];

  const activeItems = items.filter(item => item.active !== false);
  if (activeItems.length === 0) return [];

  // Build POST body
  const form = new URLSearchParams();
  form.append('itemcount', activeItems.length.toString());
  activeItems.forEach((item, index) => {
    form.append(`publishedfileids[${index}]`, item.id);
  });

  const apiUrl = 'https://api.steampowered.com/ISteamRemoteStorage/GetPublishedFileDetails/v1/';
  
  // Set up fetch dispatcher with proxy if configured
  let dispatcher = undefined;
  if (proxyUrl) {
    try {
      dispatcher = new ProxyAgent(proxyUrl);
    } catch (err) {
      console.warn(`[SteamProvider] Proxy setup error (${proxyUrl}):`, err.message);
    }
  }

  const fetchOptions = {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
      'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36'
    },
    body: form.toString(),
    dispatcher,
    signal: AbortSignal.timeout(12000)
  };

  let json = null;
  try {
    const res = await undiciFetch(apiUrl, fetchOptions);
    if (!res.ok) {
      throw new Error(`Steam API responded with HTTP ${res.status}`);
    }
    json = await res.json();
  } catch (err) {
    // If proxy failed, attempt direct connection as fallback
    if (dispatcher) {
      console.warn(`[SteamProvider] Proxy fetch failed (${err.message}), retrying directly...`);
      try {
        const fallbackRes = await undiciFetch(apiUrl, { ...fetchOptions, dispatcher: undefined });
        if (fallbackRes.ok) {
          json = await fallbackRes.json();
        }
      } catch (fallbackErr) {
        throw new Error(`Steam API failed both via proxy and direct: ${err.message} / ${fallbackErr.message}`);
      }
    } else {
      throw err;
    }
  }

  const detailsList = json?.response?.publishedfiledetails || [];
  const resultMap = new Map(detailsList.map(d => [d.publishedfileid, d]));

  return activeItems.map(item => {
    const raw = resultMap.get(item.id) || {};
    return {
      id: item.id,
      title: raw.title || item.alias || `Workshop Item ${item.id}`,
      alias: item.alias || raw.title,
      game: item.game || (raw.consumer_app_id === 322330 ? "Don't Starve Together" : (raw.consumer_app_id === 431960 ? "Wallpaper Engine" : "Steam")),
      previewUrl: raw.preview_url || '',
      subscriptions: Number(raw.subscriptions) || 0,
      lifetimeSubscriptions: Number(raw.lifetime_subscriptions) || 0,
      favorited: Number(raw.favorited) || 0,
      lifetimeFavorited: Number(raw.lifetime_favorited) || 0,
      views: Number(raw.views) || 0,
      timeUpdated: raw.time_updated ? raw.time_updated * 1000 : null,
      timeCreated: raw.time_created ? raw.time_created * 1000 : null,
      workshopUrl: `https://steamcommunity.com/sharedfiles/filedetails/?id=${item.id}`,
      status: raw.result === 1 ? 'ok' : 'error',
      fetchedAt: new Date().toISOString()
    };
  });
}
