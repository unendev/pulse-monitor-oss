/** Describe the configured X feed without silently substituting recommendations. */
export function resolveTwitterFeed(config = {}) {
  const accounts = [...new Set((config.accounts || []).map(a => typeof a === 'string' ? a : a.username)
    .filter(x => typeof x === 'string').map(x => x.replace(/^@/, '').toLowerCase()).filter(x => /^[a-z0-9_]{1,15}$/.test(x)))].sort();
  const mode = config.mode || (accounts.length ? 'accounts' : 'for_you');
  if (!['accounts', 'for_you'].includes(mode)) throw new Error('Unsupported X feed mode');
  if (mode === 'accounts' && !accounts.length) throw new Error('No valid X accounts configured');
  const query = accounts.map(x => `from:${x}`).join(' OR ');
  return { mode, accounts: mode === 'accounts' ? accounts : [],
    feedKey: mode === 'accounts' ? `accounts:${accounts.join(',')}` : 'for_you',
    url: mode === 'accounts' ? `https://x.com/search?q=${encodeURIComponent(`(${query})`)}&src=typed_query&f=live` : 'https://x.com/home' };
}
export function filterTwitterFeed(tweets, feed) {
  return (tweets || []).filter(t => feed.mode !== 'accounts' || feed.accounts.includes(String(t.username || '').toLowerCase()));
}
