import test from 'node:test';
import assert from 'node:assert/strict';
import { assessSourceHealth } from '../services/intelHealth.js';
const now = Date.parse('2026-11-18T12:00:00Z');
test('source coverage requires data and fresh successful observation', () => {
  const fresh = { status: 'ok', count: 10, lastSuccessAt: '2026-11-18T11:00:00Z' };
  assert.equal(assessSourceHealth(fresh, now).covered, true);
  for (const sample of [
    { ...fresh, count: 0 }, { ...fresh, status: 'error' },
    { ...fresh, lastSuccessAt: '2026-09-14T12:00:00Z' },
    { ...fresh, lastSuccessAt: undefined },
    { ...fresh, lastSuccessAt: '2026-12-01T12:00:00Z' }
  ]) assert.equal(assessSourceHealth(sample, now).covered, false);
});
test('an online bridge does not certify a stale message database', () => {
  assert.equal(assessSourceHealth({status:'online', count:1, lastSuccessAt:'2026-11-09T10:11:31Z'}, now).status, 'stale');
});
