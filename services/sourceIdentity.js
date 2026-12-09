// Identity excludes expiring access credentials. Keep the original URL for navigation.
export function canonicalSourceUrl(value) {
  try {
    const url = new URL(value);
    if (url.hostname === 'xiaohongshu.com' || url.hostname.endsWith('.xiaohongshu.com')) {
      const match = url.pathname.match(/^\/(?:explore|discovery\/item)\/([0-9a-f]{24})(?:\/|$)/i);
      if (match) return `https://www.xiaohongshu.com/explore/${match[1].toLowerCase()}`;
    }
  } catch (_) {}
  return String(value || '');
}
