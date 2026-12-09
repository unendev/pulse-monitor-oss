import test from 'node:test';import assert from 'node:assert/strict';import vm from 'node:vm';import fs from 'node:fs';
const src=fs.readFileSync(new URL('../extensions/pulse-companion/social-daily.js',import.meta.url),'utf8');
function fixture(saved={},direct={items:[{platform:'bilibili',url:'a'}]}){
 const local={...saved},session={},removed=[],created=[],listeners=[];let count=0;const tabs=new Map();
 const storage=data=>({get:async key=>typeof key==='string'?{[key]:data[key]}:data,set:async values=>Object.assign(data,structuredClone(values)),remove:async key=>{delete data[key]}});
 const context=vm.createContext({crypto:{randomUUID:()=>`nonce${++count}`},Date,setTimeout,clearTimeout,AbortSignal,URL,console,fetch:async()=>({ok:true,json:async()=>({success:true})}),SocialAPI:{fetchPlatform:async()=>direct},chrome:{storage:{local:storage(local),session:storage(session)},alarms:{create:async()=>{},clear:async()=>{},onAlarm:{addListener:f=>listeners.push(f)}},tabs:{create:async options=>{const t={id:++count,...options};created.push(t);tabs.set(t.id,t);return t},update:async(id,changes)=>Object.assign(tabs.get(id),changes),get:async id=>tabs.get(id),remove:async id=>{removed.push(id);tabs.delete(id)}},scripting:{executeScript:async()=>{}}}});vm.runInContext(src,context);return {context,api:context.PulseSocialDaily,local,session,removed,created,tabs};
}
test('daily state survives restarts and does not replay failures during cooldown',async()=>{
 const f=fixture();const first=await f.api.run();assert.equal(first.attempted,3);assert.equal(f.local.socialDailyState.bilibili.count,1);assert.equal((await f.api.run()).attempted,0);assert.equal((await fixture(f.local).api.run()).attempted,0);
 assert.equal(f.api.due({lastAttempt:new Date().toISOString()},Date.now()+86400001),true);
});
test('only owned source tabs may settle managed capture and zero is failure',async()=>{
 const f=fixture({}, {items:[]});const run=f.api.run();
 for(let i=0;i<3;i++){while(f.created.length<=i)await new Promise(r=>setTimeout(r,1));const t=f.created[i];assert.equal(t.active,false);assert.equal(f.api.context(t.id).managed,true);assert.equal(f.api.report(999,{scanComplete:true,count:40}),false);f.api.report(t.id,{scanComplete:true,count:i===0?0:2});}
 await run;assert.equal(f.local.socialDailyState.bilibili.status,'error');assert.equal(f.local.socialDailyState.xiaohongshu.count,2);assert.equal(f.removed.length,3);assert.equal(f.local.socialDailyLease,undefined);
});
test('navigation away is never closed and concurrent runs reject',async()=>{
 const f=fixture({}, {items:[]});const run=f.api.run();assert.equal((await f.api.run()).error,'busy');
 for(let i=0;i<3;i++){while(f.created.length<=i)await new Promise(r=>setTimeout(r,1));const t=f.created[i];f.tabs.get(t.id).url='https://example.com/';f.api.report(t.id,{scanComplete:true,count:1});}await run;assert.equal(f.removed.length,0);
});
test('expired leases cannot close reused IDs after browser restart',async()=>{
 const f=fixture({socialDailyLease:{tabId:9,platform:'bilibili',expires:0,nonce:'old'}});f.tabs.set(9,{url:'https://www.bilibili.com/'});await f.api.recover();assert.equal(f.removed.length,0);assert.equal(f.local.socialDailyLease,undefined);
});

test('API-phase worker interruption becomes error without consuming another daily attempt',async()=>{
 const lastAttempt=new Date().toISOString();const f=fixture({socialDailyState:{bilibili:{status:'running',lastAttempt}}});await f.api.recover();assert.equal(f.local.socialDailyState.bilibili.error,'capture_interrupted');assert.equal(f.local.socialDailyState.bilibili.lastAttempt,lastAttempt);
});
test('valid API items with failed ingestion never create fallback tabs',async()=>{
 const f=fixture();f.context.fetch=async url=>({ok:true,json:async()=>({success:!url.includes('ingest-social')})});
 await f.api.run();assert.equal(f.created.length,0);assert.equal(f.local.socialDailyState.bilibili.error,'ingest_failed');assert.equal(f.local.socialDailyState.bilibili.status,'error');
});
test('known invalid login stops without opening a fallback page',async()=>{
 const f=fixture({}, {items:[],needsPage:false,error:'login_required'});await f.api.run();assert.equal(f.created.length,0);assert.equal(f.local.socialDailyState.bilibili.error,'login_required');
});

test('daily command accepts only this extension popup, including popup opened in a tab',()=>{
 const background=fs.readFileSync(new URL('../extensions/pulse-companion/background.js',import.meta.url),'utf8');
 const guard=background.match(/req.action === 'trigger_social_daily' && ([^\n]+)\) \{/)[1];
 const authorize=new Function('sender','chrome',`return ${guard}`);
 const chrome={runtime:{id:'own',getURL:path=>'chrome-extension://own/'+path}};
 assert.equal(authorize({id:'own',url:chrome.runtime.getURL('popup.html'),tab:{id:1}},chrome),true);
 assert.equal(authorize({id:'own',url:chrome.runtime.getURL('popup.html')},chrome),true);
 assert.equal(authorize({id:'own',url:'https://www.bilibili.com/',tab:{id:2}},chrome),false);
 assert.equal(authorize({id:'other',url:chrome.runtime.getURL('popup.html')},chrome),false);
});

test('manual retry selects failed source after five minutes and preserves successful sources',async()=>{
 const lastAttempt=new Date(Date.now()-360000).toISOString(),lastSuccess='2026-11-01T00:00:00Z';
 const f=fixture({socialDailyState:{bilibili:{status:'ok',lastAttempt,lastSuccess},xiaohongshu:{status:'ok',lastAttempt,lastSuccess},douyin:{status:'error',lastAttempt,lastSuccess}}});
 const result=await f.api.run({retryFailed:true});assert.equal(result.attempted,1);assert.equal(f.local.socialDailyState.bilibili.lastAttempt,lastAttempt);assert.ok(f.local.socialDailyState.douyin.lastRetry);assert.equal((await f.api.run({retryFailed:true})).attempted,0);
});
test('manual retry respects minimum delay and persisted 24h retry allowance',async()=>{
 const recent=new Date().toISOString(),older=new Date(Date.now()-360000).toISOString(),lastSuccess='2026-11-01T00:00:00Z';
 const f=fixture({socialDailyState:{bilibili:{status:'error',lastAttempt:recent,lastSuccess},xiaohongshu:{status:'error',lastAttempt:older,lastRetry:older,lastSuccess},douyin:{status:'ok',lastAttempt:older,lastSuccess}}});
 assert.equal((await f.api.run({retryFailed:true})).attempted,0);assert.equal(f.local.socialDailyState.bilibili.lastSuccess,lastSuccess);assert.equal((await fixture(f.local).api.run({retryFailed:true})).attempted,0);
});
