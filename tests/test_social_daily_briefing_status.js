import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { getDailyFullBriefing } from '../services/briefingEngine.js';
import { getSocialDailyStatus, normalizeSocialDailyStatus, saveSocialDailyStatus } from '../services/socialDailyStatus.js';

const now = new Date();
const recent = new Date(now.getTime() - 5 * 60_000).toISOString();
const briefing = getDailyFullBriefing({
  socialDailyStatus: {
    platforms: {
      bilibili: { status: 'ok', count: 18, mode: 'api', lastAttempt: recent, lastSuccess: recent },
      xiaohongshu: { status: 'ok', count: 40, mode: 'page', lastAttempt: recent, lastSuccess: recent },
      douyin: { status: 'error', count: 0, mode: 'page', lastAttempt: recent, error: 'no_items' }
    }
  }
});

for (const [platform, count] of [['bilibili', 18], ['xiaohongshu', 40]]) {
  assert.equal(briefing.platforms[platform].status, 'ok');
  assert.equal(briefing.platforms[platform].covered, true);
  assert.equal(briefing.platforms[platform].dailyCapture.count, count);
  assert.match(briefing.platforms[platform].summary, /同步条数不等于新增数/);
}
assert.equal(briefing.platforms.douyin.status, 'error');
assert.equal(briefing.platforms.douyin.covered, false);
assert.match(briefing.markdownTable, /\[采集失败\]/);

const qqRecent = new Date(Date.now() - 9 * 60 * 60_000).toISOString();
const qqBriefing = getDailyFullBriefing({
  socialDailyStatus: { platforms: {} },
  qqSyncState: { lastSuccess: qqRecent }
});
assert.equal(qqBriefing.platforms.qq.status, 'ok', 'a recent QQ database sync must override a missing/unknown chat digest timestamp');
assert.equal(qqBriefing.platforms.qq.covered, true, 'a recent QQ database sync must count as fresh source evidence');
assert.equal(qqBriefing.platforms.qq.lastSync, qqRecent);

const normalized = normalizeSocialDailyStatus({
  bilibili: { status: 'ok', count: 99, mode: 'api', lastSuccess: recent },
  qq: { status: 'ok', count: 5, lastSuccess: recent },
  douyin: { status: 'error', count: -4, lastAttempt: 'not-a-time', error: 'x'.repeat(100) }
});
assert.deepEqual(Object.keys(normalized.platforms).sort(), ['bilibili', 'douyin']);
assert.equal(normalized.platforms.bilibili.count, 40);
assert.equal(normalized.platforms.douyin.count, 0);
assert.equal(normalized.platforms.douyin.lastAttempt, undefined);
assert.equal(normalized.platforms.douyin.error.length, 80);

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pulse-social-status-'));
const statusPath = path.join(tempDir, 'status.json');
try {
  saveSocialDailyStatus({ bilibili: { status: 'ok', count: 18, lastSuccess: recent } }, statusPath);
  saveSocialDailyStatus({ douyin: { status: 'error', count: 0, lastAttempt: recent } }, statusPath);
  const saved = getSocialDailyStatus(statusPath);
  assert.equal(saved.platforms.bilibili.count, 18, 'partial updates must preserve other sources');
  assert.equal(saved.platforms.douyin.status, 'error');
} finally {
  fs.rmSync(tempDir, { recursive: true, force: true });
}

console.log('PASS: social capture freshness is reflected without confusing sync counts with new items');
