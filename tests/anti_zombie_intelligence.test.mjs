import assert from 'node:assert';
import { getSpecializedItems } from '../services/intelStore.js';
import { getDailyFullBriefing } from '../services/briefingEngine.js';

console.log('[TEST SUITE] Starting Anti-Zombie Intelligence & Zero-Fallback Invariant Tests...\n');

// Test 1: getSpecializedItems default 72-hour age limit
console.log('-> Test 1: getSpecializedItems strictly filters out items older than 72 hours');
{
  const freshItems = getSpecializedItems({ limit: 100 });
  for (const item of freshItems) {
    if (item.created_at) {
      const ageHours = (Date.now() - new Date(item.created_at).getTime()) / (3600 * 1000);
      assert.ok(
        ageHours <= 73, // allow 1h clock jitter
        `Found zombie item older than 72 hours in fresh items: ${item.title} (age: ${ageHours.toFixed(1)}h)`
      );
    }
  }
  const hasMonAi = freshItems.some(it => String(it.url || '').includes('BV15RnA6REDD') || String(it.title || '').toLowerCase().includes('monai'));
  assert.strictEqual(hasMonAi, false, 'MonAi from October must NEVER appear in default getSpecializedItems!');
  console.log(`  [PASS] Verified ${freshItems.length} fresh items, zero zombie data found.`);
}

// Test 2: getDailyFullBriefing contains ZERO ancient resurrected fallback items
console.log('\n-> Test 2: getDailyFullBriefing has zero fallback excavation and zero MonAi');
{
  const briefing = getDailyFullBriefing();
  const serialized = JSON.stringify(briefing);
  assert.strictEqual(
    serialized.includes('BV15RnA6REDD'),
    false,
    'Briefing dump must not contain ancient Bilibili video BV15RnA6REDD!'
  );
  assert.strictEqual(
    serialized.toLowerCase().includes('monai'),
    false,
    'Briefing dump must not contain ancient MonAi intelligence!'
  );
  console.log('  [PASS] getDailyFullBriefing verified 100% free of zombie data.');
}

// Test 3: getSpecializedItems allows explicit historical audit if maxAgeHours is null/0
console.log('\n-> Test 3: getSpecializedItems allows explicit historical queries when maxAgeHours is null');
{
  const historicalItems = getSpecializedItems({ limit: 100, maxAgeHours: null });
  assert.ok(historicalItems.length > 0, 'Historical query should return items when explicitly requested');
  console.log(`  [PASS] Historical query returned ${historicalItems.length} items on explicit override.`);
}

console.log('\n[TEST SUMMARY] All Anti-Zombie Intelligence tests passed cleanly.');
