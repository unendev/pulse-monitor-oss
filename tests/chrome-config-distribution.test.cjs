const test=require('node:test');const assert=require('node:assert/strict');const fs=require('node:fs');const os=require('node:os');const path=require('node:path');const {spawnSync}=require('node:child_process');
const engine='C:/Users/a1634/.config/mcp/generate-configs.js';const api=require(engine);
test('home resolution covers default, active, registered and deduplicates',()=>{const base=path.resolve('fixture');assert.deepEqual(api.codexHomes({codex:{additionalHomes:[path.join(base,'active'),path.join(base,'registered')]}},{CODEX_HOME:path.join(base,'active')},base),[path.join(base,'.codex'),path.join(base,'active'),path.join(base,'registered')]);});
test('section editor rejects quoted equivalent tables and accepts indentation',()=>{
 const generated='[mcp_servers.chrome-devtools]\ncommand = "node"\n';
 assert.throws(()=>api.replaceServer('[mcp_servers."chrome-devtools"]\ncommand = "bare"\n','chrome-devtools',generated),/Quoted MCP/);
 assert.equal(api.replaceServer('  [mcp_servers.chrome-devtools]\ncommand = "bare"\n','chrome-devtools',generated),generated);
});
test('CLI targets all homes, detects route drift, preserves other sections and is idempotent',t=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'pulse-mcp-fixture-'));t.after(()=>{const resolved=path.resolve(dir),temp=path.resolve(os.tmpdir());assert.ok(resolved.startsWith(temp+path.sep)&&path.basename(resolved).startsWith('pulse-mcp-fixture-'));fs.rmSync(resolved,{recursive:true,force:true});});
 const base=path.join(dir,'user'),active=path.join(dir,'active'),registered=path.join(dir,'registered');
 fs.mkdirSync(path.join(base,'.gemini','antigravity'),{recursive:true});
 const route={command:'node',args:['D:/Study/Vue-/pulse-monitor/daemons/client.mjs'],env:{ROUTE:'pulse'}};
 fs.writeFileSync(path.join(base,'.gemini','antigravity','mcp_config.json'),JSON.stringify({mcpServers:{'chrome-devtools':route,other:{command:'node'}}}));
 fs.writeFileSync(path.join(dir,'client-servers.json'),JSON.stringify({codex:{additionalHomes:[registered],preserve:['node_repl']}}));
 const script=path.join(dir,'generate-configs.js');fs.writeFileSync(script,fs.readFileSync(engine,'utf8').replace('const homedir = os.homedir();','const homedir = '+JSON.stringify(base)+';'));
 const prefix='# retained\r\nmodel = "custom"\r\n[mcp_servers.other]\r\ncommand = "untouched"\r\n';const suffix='[mcp_servers.node_repl]\r\ncommand = "host-managed"\r\n[mcp_servers.node_repl.env]\r\nTOKEN = "fixture-only"\r\n[desktop]\r\nflag = true\r\n';
 const homes=[path.join(base,'.codex'),active,registered];for(const home of homes){fs.mkdirSync(home,{recursive:true});fs.writeFileSync(path.join(home,'config.toml'),prefix+'[mcp_servers.chrome-devtools]\r\ncommand = "bare"\r\nargs = ["--autoConnect"]\r\n'+suffix);}
 const run=(...args)=>spawnSync(process.execPath,[script,...args],{encoding:'utf8',env:{...process.env,CODEX_HOME:active}});
 assert.equal(run('check','codex','--server','chrome-devtools').status,1);
 const applied=run('apply','codex','--server','chrome-devtools');assert.equal(applied.status,0,applied.stderr);
 const snapshots=homes.map(home=>fs.readFileSync(path.join(home,'config.toml'),'utf8'));for(const raw of snapshots){assert.ok(raw.startsWith(prefix));assert.ok(raw.endsWith(suffix));assert.ok(raw.includes('client.mjs'));}
 assert.equal(run('check','codex','--server','chrome-devtools').status,0);
 assert.equal(run('apply','codex','--server','chrome-devtools').status,0);assert.deepEqual(homes.map(home=>fs.readFileSync(path.join(home,'config.toml'),'utf8')),snapshots);
 // Same service name with changed args/environment must not pass check.
 const file=path.join(active,'config.toml');fs.writeFileSync(file,fs.readFileSync(file,'utf8').replace('ROUTE = "pulse"','ROUTE = "direct"'));assert.equal(run('check','codex','--server','chrome-devtools').status,1);
 for(const bad of [['check','codex','--server'],['apply','codex','--sever','chrome-devtools'],['apply','codex','--server','unknown'],['apply','codex','--server','chrome-devtools','extra']])assert.equal(run(...bad).status,1);
 const sourceFile=path.join(base,'.gemini','antigravity','mcp_config.json');
 const source=JSON.parse(fs.readFileSync(sourceFile,'utf8'));source.mcpServers['chrome-devtools'].args=['chrome-devtools-mcp.js','--autoConnect'];fs.writeFileSync(sourceFile,JSON.stringify(source));
 const beforeRejected=fs.readFileSync(file,'utf8');assert.equal(run('apply','codex','--server','chrome-devtools').status,1);assert.equal(run('check','codex','--server','chrome-devtools').status,1);assert.equal(fs.readFileSync(file,'utf8'),beforeRejected);
 assert.equal(fs.existsSync(path.join(dir,'output')),false,'targeted mode must not generate full config or sync skills');
 // Full distribution remains compatible and now covers every resolved home.
 source.mcpServers['chrome-devtools']=route;fs.writeFileSync(sourceFile,JSON.stringify(source));fs.mkdirSync(path.join(base,'.gemini','antigravity','skills'),{recursive:true});
 const full=run('apply','codex');assert.equal(full.status,0,full.stderr);
 const checked=run('check','codex');assert.equal(checked.status,0,checked.stdout+checked.stderr);
 for(const home of homes){const raw=fs.readFileSync(path.join(home,'config.toml'),'utf8');assert.ok(raw.includes('host-managed'));assert.ok(raw.includes('model = "custom"'));assert.ok(raw.includes('client.mjs'));}

});
