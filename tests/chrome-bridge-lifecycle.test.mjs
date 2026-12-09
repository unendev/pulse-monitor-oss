import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { retainBrowserConnection } from '../daemons/chromeBridgeLifecycle.mjs';
import 'file:///E:/Tool/npm_global/node_modules/chrome-devtools-mcp/build/src/utils/polyfill.js';
import { BrowserManager } from 'file:///E:/Tool/npm_global/node_modules/chrome-devtools-mcp/build/src/BrowserManager.js';
import { McpServer } from 'file:///E:/Tool/npm_global/node_modules/chrome-devtools-mcp/build/src/index.js';
import { puppeteer } from 'file:///E:/Tool/npm_global/node_modules/chrome-devtools-mcp/build/src/third_party/index.js';
import { ConfigParser } from 'file:///E:/Tool/npm_global/node_modules/chrome-devtools-mcp/build/src/config/ConfigParser.js';
import { VERSION } from 'file:///E:/Tool/npm_global/node_modules/chrome-devtools-mcp/build/src/version.js';

// Only the physical Chrome transport is substituted. Upstream manager/session code is real.
function config() {
 const previous=process.argv;
 process.argv=['node','test','--browserUrl','http://offline.invalid','--no-usage-statistics','--no-performance-crux'];
 try{return new ConfigParser(VERSION).parseConfig();}finally{process.argv=previous;}
}
function browser(){const b=new EventEmitter();b.connected=true;b.disconnectCalls=0;b.disconnect=async()=>{b.disconnectCalls++;b.connected=false;b.emit('disconnected');};return b;}
async function fixture(fn){const previous=puppeteer.connect;let connects=0;let current=browser();puppeteer.connect=async()=>{connects++;await new Promise(r=>setTimeout(r,5));return current;};const cfg=config();const manager=new BrowserManager(cfg);const shutdown=retainBrowserConnection(manager);try{await fn({manager,cfg,shutdown,get connects(){return connects;},get current(){return current;},replace(){current=browser();}});}finally{await shutdown();puppeteer.connect=previous;}}

test('real upstream manager shares concurrent connection and retains it across timeout abandonment',async()=>fixture(async f=>{
 assert.equal(f.connects,0);
 const connecting=f.manager.ensureBrowser();f.manager.abandonPendingAttempt();
 const [a,b]=await Promise.all([connecting,f.manager.ensureBrowser()]);assert.equal(a,b);assert.equal(f.connects,1);
 await f.manager.close();f.manager[Symbol.dispose]();await f.manager[Symbol.asyncDispose]();await a.disconnect();
 assert.equal(a.disconnectCalls,0);assert.equal(await f.manager.ensureBrowser(),a);assert.equal(f.connects,1);
}));

test('real upstream McpServer session creation/close stays lazy and client close retains shared browser',async()=>fixture(async f=>{
 const first=await McpServer.from(f.cfg,{browserManager:f.manager});
 const second=await McpServer.from(f.cfg,{browserManager:f.manager});
 assert.equal(f.connects,0); // initialize/list-tools and TCP probes need no browser
 await f.manager.ensureBrowser();await first.close();await second.close();
 assert.equal(f.current.disconnectCalls,0);assert.equal(await f.manager.ensureBrowser(),f.current);assert.equal(f.connects,1);
}));

test('real disconnection never reconnects in background; next explicit ensure connects once',async()=>fixture(async f=>{
 const old=await f.manager.ensureBrowser();old.connected=false;old.emit('disconnected');f.replace();
 await new Promise(r=>setTimeout(r,20));assert.equal(f.connects,1);
 assert.equal(await f.manager.ensureBrowser(),f.current);assert.equal(f.connects,2);
}));

test('daemon shutdown restores actual disconnect without closing user Chrome',async()=>fixture(async f=>{
 const b=await f.manager.ensureBrowser();await f.shutdown();assert.equal(b.disconnectCalls,1);assert.equal(b.connected,false);
}));

import net from 'node:net';
import { spawn } from 'node:child_process';
import { readFile } from 'node:fs/promises';
async function clientOn(port,input='') {
 const source=await readFile(new URL('../daemons/client.mjs',import.meta.url),'utf8');
 assert.ok(source.includes('const PORT = 13579;'));
 // Execute production client unchanged except its port, exclusively against fixture TCP.
 const child=spawn(process.execPath,['--input-type=module','-e',source.replace('const PORT = 13579;',`const PORT = ${port};`)],{stdio:['pipe','pipe','pipe']});
 let stdout='',stderr='';child.stdout.on('data',b=>stdout+=b);child.stderr.on('data',b=>stderr+=b);child.stdin.on('error',()=>{});
 const deadline=setTimeout(()=>child.kill(),3000);
 const done=new Promise(resolve=>child.once('exit',(code)=>resolve({code,stdout,stderr})));
 child.stdin.end(input);const result=await done;clearTimeout(deadline);return result;
}
test('production stdio client forwards bytes and stdin EOF closes only its TCP session',async()=>{
 let ended=false;const server=net.createServer(s=>{s.on('data',d=>s.write(d));s.on('end',()=>ended=true);});
 await new Promise(r=>server.listen(0,'127.0.0.1',r));
 try{const result=await clientOn(server.address().port,'{"jsonrpc":"2.0"}\n');assert.equal(result.code,0);assert.equal(result.stdout,'{"jsonrpc":"2.0"}\n');assert.equal(ended,true);}finally{await new Promise(r=>server.close(r));}
});
test('production stdio client fails clearly when gateway unavailable; no launch fallback',async()=>{
 const server=net.createServer();await new Promise(r=>server.listen(0,'127.0.0.1',r));const port=server.address().port;await new Promise(r=>server.close(r));
 const result=await clientOn(port);assert.equal(result.code,1);assert.match(result.stderr,/Client Bridge Error.*ECONNREFUSED/);assert.equal(result.stdout,'');
});
