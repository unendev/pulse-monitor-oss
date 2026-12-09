/** Require an explicit matching source URL before reusing miner output. */
export function matchesTranscriptSource(expected, actual) {
  try {
    const a = new URL(expected), b = new URL(actual);
    if (!['http:', 'https:'].includes(a.protocol) || !['http:', 'https:'].includes(b.protocol)) return false;
    const identify = u => {
      const host = u.hostname.toLowerCase().replace(/^www\./, '');
      if (host === 'bilibili.com') return 'bilibili:' + (u.pathname.match(/\/video\/([a-zA-Z0-9]+)/)?.[1] || u.pathname) + ':p' + (u.searchParams.get('p') || '1');
      if (host === 'youtube.com') return 'youtube:' + (u.searchParams.get('v') || u.pathname.split('/').filter(Boolean).at(-1));
      if (host === 'youtu.be') return 'youtube:' + u.pathname.split('/').filter(Boolean)[0];
      return host + u.pathname.replace(/\/$/, '');
    };
    return identify(a) === identify(b);
  } catch { return false; }
}
