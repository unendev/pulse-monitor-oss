import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const CONFIG_PATH = path.join(__dirname, '..', 'config.json');

const DEFAULT_BASE_URL = 'http://127.0.0.1:8300';
const DEFAULT_MODEL = 'gemini-4-hydrogen';
const DEFAULT_API_KEY = 'sk-geminixxxxx';
const CACHE_TTL_MS = 5 * 60 * 1000;
const MODELS_TIMEOUT_MS = 2000;

const LEGACY_MODELS = new Set(['gemini-3.8-flash', 'gemini-2.5-flash']);

const modelsCache = new Map(); // baseUrl -> { models: string[], fetchedAt: number }

function readConfigSafe() {
  try {
    return JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf-8'));
  } catch (_) {
    return {};
  }
}

function normalizeBaseUrl(rawUrl) {
  const cleaned = String(rawUrl || DEFAULT_BASE_URL)
    .trim()
    .replace(/\/v1\/chat\/completions\/?$/i, '')
    .replace(/\/v1\/models\/?$/i, '')
    .replace(/\/+$/, '');
  return cleaned || DEFAULT_BASE_URL;
}

function isLegacyOrDeprecated(modelEntry) {
  if (!modelEntry) return true;
  if (typeof modelEntry === 'object') {
    if (modelEntry.deprecated === true || modelEntry.status === 'deprecated') return true;
  }
  const id = typeof modelEntry === 'string' ? modelEntry : String(modelEntry.id || '');
  if (!id) return true;
  return LEGACY_MODELS.has(id.toLowerCase());
}

/**
 * Synchronous fallback helper when an async call is not possible.
 * Never returns legacy model names (gemini-3.8-flash / gemini-2.5-flash).
 */
export function getConfiguredLlmFallback(config = null) {
  const cfg = config || readConfigSafe();
  const proxyCfg = cfg?.geminiProxy || {};
  const baseUrl = normalizeBaseUrl(proxyCfg.url);
  const rawModel = String(proxyCfg.model || '').trim();
  const model = (!rawModel || LEGACY_MODELS.has(rawModel.toLowerCase())) ? DEFAULT_MODEL : rawModel;
  const apiKey = proxyCfg.apiKey || DEFAULT_API_KEY;
  return {
    baseUrl,
    url: `${baseUrl}/v1/chat/completions`,
    model,
    apiKey
  };
}

async function fetchLiveModels(baseUrl) {
  const cached = modelsCache.get(baseUrl);
  if (cached && (Date.now() - cached.fetchedAt) < CACHE_TTL_MS) {
    return cached.models;
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), MODELS_TIMEOUT_MS);
  try {
    const res = await fetch(`${baseUrl}/v1/models`, {
      method: 'GET',
      signal: controller.signal
    });
    if (!res.ok) return null;
    const json = await res.json();
    const rawList = Array.isArray(json?.data) ? json.data : (Array.isArray(json) ? json : []);
    const liveIds = rawList
      .filter(entry => !isLegacyOrDeprecated(entry))
      .map(entry => (typeof entry === 'string' ? entry : String(entry.id || '')).trim())
      .filter(Boolean);

    if (liveIds.length > 0) {
      modelsCache.set(baseUrl, { models: liveIds, fetchedAt: Date.now() });
      return liveIds;
    }
    return null;
  } catch (_) {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Dynamically resolves the active LLM target from <geminiProxy.url>/v1/models
 * with a 5-minute in-memory cache and 2s timeout.
 *
 * Selection priority:
 * 1. options.preferredModel or config.geminiProxy.model if present in live /v1/models
 * 2. Any live model containing 'hydrogen' (preferring 'gemini-4-hydrogen')
 * 3. First live non-deprecated model in /v1/models
 * 4. Offline fallback: config.geminiProxy.model || 'gemini-4-hydrogen' (never legacy models)
 */
export async function resolveLlmTarget(config = null, options = {}) {
  const cfg = config || readConfigSafe();
  const proxyCfg = cfg?.geminiProxy || {};
  const baseUrl = normalizeBaseUrl(options.url || options.baseUrl || proxyCfg.url);
  const apiKey = options.apiKey || proxyCfg.apiKey || DEFAULT_API_KEY;

  const preferredCandidates = [options.preferredModel, proxyCfg.model]
    .map(m => String(m || '').trim())
    .filter(m => m && !LEGACY_MODELS.has(m.toLowerCase()));

  const liveModels = await fetchLiveModels(baseUrl);
  let selectedModel = null;
  let source = 'fallback';

  if (Array.isArray(liveModels) && liveModels.length > 0) {
    source = 'live_models';
    for (const candidate of preferredCandidates) {
      if (liveModels.includes(candidate)) {
        selectedModel = candidate;
        break;
      }
    }
    if (!selectedModel) {
      selectedModel = liveModels.find(id => id.toLowerCase() === DEFAULT_MODEL)
        || liveModels.find(id => id.toLowerCase().includes('hydrogen'))
        || liveModels[0];
    }
  } else {
    selectedModel = preferredCandidates[0] || DEFAULT_MODEL;
  }

  return {
    baseUrl,
    url: `${baseUrl}/v1/chat/completions`,
    model: selectedModel,
    apiKey,
    source,
    availableModels: liveModels || []
  };
}

export function clearLlmModelsCache() {
  modelsCache.clear();
}
