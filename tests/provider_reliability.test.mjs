import test from 'node:test';
import assert from 'node:assert/strict';
import {cleanHtml, assembleTelegramResult, fetchTelegramMetrics} from '../providers/telegram.js';
import {fetchTwitterMetrics} from '../providers/twitter.js';
import {fetchRuanyifengMetrics} from '../providers/ruanyifeng.js';
import {matchesTranscriptSource} from '../services/transcriptIdentity.js';

test('Telegram retains hyperlink targets but excludes unsafe protocols', () => {
 assert.equal(cleanHtml('<a href="https://example.com?q=1&amp;b=2">下载</a>'), '下载 (https://example.com?q=1&b=2)');
 assert.equal(cleanHtml('<a href="javascript:alert(1)">标题</a>'), '标题');
});
test('Telegram partial failure retains only failed channel history with stale state', () => {
 const old={updatedAt:'2020-01-01',channels:[{username:'b',lastSuccess:'2020-01-01'}],messages:[{id:'b/1',channelUsername:'b'}]};
 const r=assembleTelegramResult(['a','b'],[{status:'fulfilled',value:{messages:[{id:'a/1'}]}},{status:'rejected',reason:new Error('403')}],old);
 assert.equal(r.status,'warning'); assert.equal(r.messages.length,2);assert.equal(r.channels[1].status,'stale');assert.equal(r.channels[1].lastSuccess,'2020-01-01');
 const empty=assembleTelegramResult(['a'],[{status:'fulfilled',value:{messages:[]}}]);assert.equal(empty.status,'error');assert.equal(empty.updatedAt,null);
});
test('Telegram awaits cold fetch once and writes same failed status', async () => {
 let calls=0, saved;
 const runtime={loadCache:()=>null,fetchChannel:async()=>{calls++;throw new Error('offline')},saveCache:r=>saved=r};
 const r=await fetchTelegramMetrics({channels:['a']},null,runtime);assert.equal(calls,1);assert.equal(r.status,'error');assert.equal(saved.status,'error');
});
test('Twitter failed refresh does not retimestamp stale cache as success', async () => {
 const old={status:'ok',feedKey:'for_you',updatedAt:'2020-01-01',tweets:[{id:'1'}]};
 const r=await fetchTwitterMetrics({},null,{loadCache:()=>old,fetchLive:async()=>({status:'error',error:'blocked'}),saveCache:()=>assert.fail('should not save')});
 assert.equal(r.status,'stale');assert.equal(r.updatedAt,old.updatedAt);assert.equal(r.mode,'for_you');
});
test('weekly API failure falls back to raw README and markdown without cached-latest ReferenceError', async () => {
 const raw='# 科技爱好者周刊（第 500 期）\n\n## 工具\n1、[工具](https://example.com)\n描述';
 const r=await fetchRuanyifengMetrics({},null,{loadCache:()=>({issues:[{issueNumber:412},{},{}],fetchedAt:'2020-01-01'}),saveCache:()=>{},fetch:async url=>url.includes('api.github.com')?{ok:false,status:403}:url.endsWith('README.md')?{ok:true,text:async()=> '[最新](docs/issue-500.md)'}:{ok:true,text:async()=>raw}});
 assert.equal(r.status,'ok');assert.equal(r.issueNumber,500);assert.equal(r.content,raw);
});
test('transcripts require matching video ID including Bilibili part', () => {
 assert.ok(matchesTranscriptSource('https://www.bilibili.com/video/BV123?p=2&track=abc','https://www.bilibili.com/video/BV123?p=2'));
 assert.ok(!matchesTranscriptSource('https://www.bilibili.com/video/BV123?p=2','https://www.bilibili.com/video/BV123'));
 assert.ok(!matchesTranscriptSource('https://a.com/a',undefined));
 assert.ok(!matchesTranscriptSource('https://a.com/a','https://a.com/b'));
 assert.ok(matchesTranscriptSource('https://youtu.be/abc','https://www.youtube.com/watch?v=abc'));
});

import {resolveTwitterFeed, filterTwitterFeed} from '../services/twitterFeed.js';
test('configured X accounts select authenticated latest search and filter unrelated authors', async () => {
 const config={accounts:[{username:'ExampleA'},'@exampleB','ExampleA']};
 const feed=resolveTwitterFeed(config);
 assert.equal(feed.mode,'accounts');assert.equal(new URL(feed.url).searchParams.get('f'),'live');
 assert.equal(new URL(feed.url).searchParams.get('q'),'(from:examplea OR from:exampleb)');
 assert.equal(filterTwitterFeed([{username:'random'},{username:'ExampleA'}],feed).length,1);
 let saved, seen;
 const r=await fetchTwitterMetrics(config,null,{loadCache:()=>({status:'ok',feedKey:'for_you',updatedAt:new Date().toISOString(),tweets:[{username:'random'}]}),saveCache:r=>saved=r,fetchLive:async(_, c)=>{seen=c;return {status:'ok',tweets:[{username:'ExampleA'},{username:'random'}]}}});
 assert.equal(seen,config);assert.equal(r.mode,'accounts');assert.equal(r.tweets.length,1);assert.equal(saved.feedKey,feed.feedKey);
 assert.equal(resolveTwitterFeed({...config,mode:'for_you'}).mode,'for_you');
 assert.throws(()=>resolveTwitterFeed({mode:'accounts',accounts:['invalid name']}));
});
