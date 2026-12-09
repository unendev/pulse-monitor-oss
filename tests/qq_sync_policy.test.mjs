import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {checkDailyQQSync, isDailyQQSyncDue, isQQSyncRunning} from '../services/qqSyncPolicy.js';
test('daily cooldown survives midnight and includes failed attempts', () => {
  const now = Date.parse('2026-11-18T01:00:00Z');
  assert.equal(isDailyQQSyncDue({lastAttempt:'2026-11-17T23:00:00Z'}, now), false);
  assert.equal(isDailyQQSyncDue({lastSuccess:'2026-11-16T23:00:00Z'}, now), true);
});
test('busy computer postpones; idle attempt is persisted before dispatch and not repeated', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'qq-policy-'));
  const statePath = path.join(dir,'state.json');
  let idle = false, calls = 0;
  const args = {config:{}, statePath, getLoad:async()=>({isAvailable:idle}), isVideoBusy:()=>false,
    fetcher:async url => ({ok:true,json:async()=>url.endsWith('/health') ? {status:'online',is_syncing:false} : (calls++, {status:'cooldown'})})};
  try {
    await checkDailyQQSync(args); assert.equal(calls,0);
    idle=true; await checkDailyQQSync(args); assert.equal(calls,1);
    assert.ok(JSON.parse(await fs.readFile(statePath)).lastAttempt);
    await checkDailyQQSync(args); assert.equal(calls,1);
  } finally { await fs.rm(dir,{recursive:true,force:true}); }
});

test('accepted but timed-out dispatch blocks mining only for bounded lease', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'qq-lease-'));
  const originalNow = Date.now;
  let clock = originalNow();
  Date.now = () => clock;
  const args = {config:{}, statePath:path.join(dir,'state.json'),getLoad:async()=>({isAvailable:true}),isVideoBusy:()=>false,
    fetcher:async url => { if(url.endsWith('/health')) return {ok:true,json:async()=>({status:'online',is_syncing:false})}; throw new Error('response timed out'); }};
  try {
    await assert.rejects(checkDailyQQSync(args), /timed out/);
    assert.equal(isQQSyncRunning(),true);
    clock += 8 * 60 * 1000;
    assert.equal(isQQSyncRunning(),false);
  } finally { Date.now=originalNow; await fs.rm(dir,{recursive:true,force:true}); }
});
