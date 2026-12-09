// Transport availability and content freshness are separate facts.
export function assessSourceHealth({ status, count = 0, lastSuccessAt, maxAgeHours = 24 }, now = Date.now()) {
  const timestamp = Date.parse(lastSuccessAt);
  const fresh = Number.isFinite(timestamp) && timestamp <= now + 300000 && now - timestamp <= maxAgeHours * 3600000;
  const reason = status && !['ok', 'online'].includes(status) ? status
    : count <= 0 ? 'empty' : !Number.isFinite(timestamp) ? 'unknown' : !fresh ? 'stale' : 'ok';
  return { status: reason, covered: reason === 'ok', lastSuccessAt: Number.isFinite(timestamp) ? new Date(timestamp).toISOString() : null };
}
