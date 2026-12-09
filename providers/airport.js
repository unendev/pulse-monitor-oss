import fs from 'fs';
import path from 'path';
import { ProxyAgent, fetch as undiciFetch } from 'undici';

/**
 * Format bytes to readable string (GB, MB)
 */
export function formatBytes(bytes, decimals = 2) {
  if (!bytes || bytes <= 0) return '0 B';
  const k = 1024;
  const dm = decimals < 0 ? 0 : decimals;
  const sizes = ['B', 'KB', 'MB', 'GB', 'TB', 'PB'];
  const i = Math.floor(Math.log(bytes) / Math.log(k));
  return `${parseFloat((bytes / Math.pow(k, i)).toFixed(dm))} ${sizes[i]}`;
}

// In-memory cache
let lastSuccessfulAirportMetrics = null;

/**
 * Fetch metrics for a single airport configuration
 */
async function fetchSingleAirport(itemConfig, proxyUrl = null) {
  if (!itemConfig) return null;

  let uploadBytes = 0;
  let downloadBytes = 0;
  let totalBytes = 0;
  let expireTimestamp = 0;
  let planName = itemConfig.planName || '订阅套餐';
  let resetDay = null;
  let deviceLimit = null;
  let aliveDevices = null;
  let dataSource = 'official-api';
  let success = false;

  let dispatcher = undefined;
  if (proxyUrl) {
    try {
      dispatcher = new ProxyAgent(proxyUrl);
    } catch {
      // ignore
    }
  }

  // --- TIER 1: Official Portal API (100% accurate, live database query) ---
  if (itemConfig.apiAuth) {
    try {
      const apiUrl = itemConfig.apiUrl || 'https://qe.newssid.com/api/v1/access/getSubscribe';
      const res = await undiciFetch(apiUrl, {
        method: 'GET',
        headers: {
          'Authorization': itemConfig.apiAuth,
          'Accept': 'application/json',
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36'
        },
        dispatcher,
        signal: AbortSignal.timeout(8000)
      });

      if (res.ok) {
        const json = await res.json();
        if (json.data && json.data.transfer_enable) {
          uploadBytes = json.data.u || 0;
          downloadBytes = json.data.d || 0;
          totalBytes = json.data.transfer_enable || 0;
          expireTimestamp = json.data.expired_at || 0;
          planName = json.data.plan?.name || itemConfig.planName || '200G月流量';
          resetDay = json.data.reset_day || null;
          deviceLimit = json.data.device_limit || null;
          aliveDevices = json.data.alive_ip || null;
          dataSource = 'official-api-live';
          success = true;
        }
      } else {
        console.warn(`[AirportProvider] Official API responded with HTTP ${res.status}`);
      }
    } catch (apiErr) {
      console.warn(`[AirportProvider] Official API fetch error: ${apiErr.message}`);
    }
  }

  // --- TIER 2: Subscription Link Header (Fast HEAD -> Fallback GET) ---
  if (!success && itemConfig.subscriptionUrl) {
    try {
      let res = await undiciFetch(itemConfig.subscriptionUrl, {
        method: 'HEAD',
        headers: {
          'User-Agent': 'ClashforWindows/0.20.39',
          'Accept': '*/*'
        },
        dispatcher,
        signal: AbortSignal.timeout(6000)
      }).catch(() => null);

      if (!res || !res.ok || !res.headers.get('subscription-userinfo')) {
        res = await undiciFetch(itemConfig.subscriptionUrl, {
          method: 'GET',
          headers: {
            'User-Agent': 'ClashforWindows/0.20.39',
            'Accept': '*/*'
          },
          dispatcher,
          signal: AbortSignal.timeout(8000)
        }).catch(() => null);
      }

      // If proxy fetch failed or timed out, attempt direct connection (for domestic fcapp/aliyun nodes)
      if (!res || !res.ok || !res.headers.get('subscription-userinfo')) {
        res = await undiciFetch(itemConfig.subscriptionUrl, {
          method: 'GET',
          headers: {
            'User-Agent': 'ClashforWindows/0.20.39',
            'Accept': '*/*'
          },
          signal: AbortSignal.timeout(8000)
        }).catch(() => null);
      }

      if (res && res.ok) {
        let userinfo = null;
        for (const [key, value] of res.headers.entries()) {
          if (key.toLowerCase() === 'subscription-userinfo') {
            userinfo = value;
            break;
          }
        }
        if (userinfo) {
          const pairs = userinfo.split(';').map(p => p.trim());
          const parsed = {};
          for (const pair of pairs) {
            const [k, v] = pair.split('=');
            if (k && v !== undefined) parsed[k.trim()] = Number(v.trim());
          }
          uploadBytes = parsed.upload || 0;
          downloadBytes = parsed.download || 0;
          totalBytes = parsed.total || 0;
          expireTimestamp = parsed.expire || 0;
          planName = itemConfig.planName || (totalBytes > 0 ? `${formatBytes(totalBytes)} 套餐` : '订阅套餐');
          dataSource = 'subscription-header';
          success = true;
        }
      }
    } catch {
      // ignore
    }
  }

  if (!success) {
    return null;
  }

  const usedBytes = uploadBytes + downloadBytes;
  const remainingBytes = Math.max(0, totalBytes - usedBytes);
  const usedPercent = totalBytes > 0 ? Math.min(100, (usedBytes / totalBytes) * 100) : 0;

  let expireDate = '未知';
  let daysRemaining = 0;
  if (expireTimestamp > 0) {
    const d = new Date(expireTimestamp * 1000);
    expireDate = d.toISOString().split('T')[0];
    daysRemaining = Math.max(0, Math.ceil((d.getTime() - Date.now()) / (1000 * 60 * 60 * 24)));
  }

  const airportDisplayName = itemConfig.name || '节点流量';
  let sourceDescription = `${airportDisplayName} 官网直连`;
  if (dataSource === 'subscription-header') {
    sourceDescription = `${airportDisplayName} 订阅协议实时直连`;
  }

  return {
    id: itemConfig.id || 'airport',
    name: airportDisplayName,
    website: itemConfig.website || 'https://yyssr.org/user',
    planName,
    resetDay,
    deviceLimit,
    aliveDevices,
    uploadBytes,
    uploadFormatted: formatBytes(uploadBytes),
    downloadBytes,
    downloadFormatted: formatBytes(downloadBytes),
    usedBytes,
    usedFormatted: formatBytes(usedBytes),
    totalBytes,
    totalFormatted: formatBytes(totalBytes),
    remainingBytes,
    remainingFormatted: formatBytes(remainingBytes),
    usedPercent: parseFloat(usedPercent.toFixed(1)),
    remainingPercent: parseFloat((100 - usedPercent).toFixed(1)),
    expireTimestamp,
    expireDate,
    daysRemaining,
    dataSource,
    sourceDescription,
    fetchedAt: new Date().toISOString()
  };
}

function loadCachedAirportItems() {
  if (lastSuccessfulAirportMetrics?.items) return lastSuccessfulAirportMetrics.items;
  try {
    const cachePath = path.join(process.cwd(), 'data', 'airport-cache.json');
    if (fs.existsSync(cachePath)) {
      const parsed = JSON.parse(fs.readFileSync(cachePath, 'utf-8'));
      if (Array.isArray(parsed?.items)) return parsed.items;
      if (parsed && parsed.name) return [parsed];
    }
  } catch {
    // ignore
  }
  return [];
}

/**
 * Airport Traffic Provider (Supports Multi-Airport & Single Airport with Non-Silent Degradation)
 */
export async function fetchAirportMetrics(airportConfig, proxyUrl = null) {
  if (!airportConfig) {
    throw new Error('Airport config is missing');
  }

  // Multi-airport support: items array
  if (Array.isArray(airportConfig.items) && airportConfig.items.length > 0) {
    const cachedItems = loadCachedAirportItems();
    const itemResults = await Promise.all(
      airportConfig.items.map(async (item) => {
        const live = await fetchSingleAirport(item, proxyUrl);
        if (live) return live;

        // Non-silent fallback: retain last cached metrics for this airport and mark authExpired: true
        const cached = cachedItems.find(c => (item.id && c.id === item.id) || c.name === item.name);
        if (cached) {
          return {
            ...cached,
            authExpired: true,
            sourceDescription: `${item.name || cached.name} 凭证待刷新 (缓存快照)`
          };
        }
        return null;
      })
    );

    const validItems = itemResults.filter(Boolean);
    if (validItems.length === 0) {
      return null;
    }

    // First item is primary (SS-ID in first position)
    const primary = validItems[0];
    const result = {
      ...primary,
      items: validItems,
      isMulti: true,
      fetchedAt: new Date().toISOString()
    };
    lastSuccessfulAirportMetrics = result;
    return result;
  }

  // Single airport fallback
  const singleResult = await fetchSingleAirport(airportConfig, proxyUrl);
  if (singleResult) {
    lastSuccessfulAirportMetrics = singleResult;
  }
  return singleResult;
}
