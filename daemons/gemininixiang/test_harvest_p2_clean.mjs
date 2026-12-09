import fs from 'fs';
import path from 'path';
import { spawn, execSync } from 'child_process';

const CHROME_EXE = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const USER_DATA = 'C:\\Users\\a1634\\AppData\\Local\\Google\\Chrome\\User Data';
const TEMP_DIR = 'C:\\Users\\a1634\\AppData\\Local\\Temp\\Chrome_Harvest_P2';
const port = 9223;

async function run() {
  if (fs.existsSync(TEMP_DIR)) {
    try { fs.rmSync(TEMP_DIR, { recursive: true, force: true }); } catch (_) {}
  }
  fs.mkdirSync(TEMP_DIR, { recursive: true });

  console.log('1. 拷贝 Local State 与 Profile 2...');
  fs.copyFileSync(path.join(USER_DATA, 'Local State'), path.join(TEMP_DIR, 'Local State'));
  
  // 复制整个 Profile 2，排除冗余缓存
  fs.cpSync(path.join(USER_DATA, 'Profile 2'), path.join(TEMP_DIR, 'Profile 2'), {
    recursive: true,
    filter: (src) => !src.includes('Cache') && !src.includes('Media') && !src.includes('blob_storage')
  });
  console.log('2. 拷贝完成，拉起无头 Chrome...');

  const chromeProc = spawn(CHROME_EXE, [
    `--user-data-dir=${TEMP_DIR}`,
    '--profile-directory=Profile 2',
    `--remote-debugging-port=${port}`,
    '--headless=new',
    '--disable-gpu',
    '--no-first-run',
    '--no-default-browser-check',
    'https://gemini.google.com/app'
  ]);

  try {
    let target = null;
    for (let i = 0; i < 20; i++) {
      await new Promise(r => setTimeout(r, 600));
      try {
        const res = await fetch(`http://127.0.0.1:${port}/json`);
        if (res.ok) {
          const list = await res.json();
          target = list.find(t => t.type === 'page' && t.url && t.url.includes('gemini.google.com'));
          if (target && target.webSocketDebuggerUrl) break;
        }
      } catch (_) {}
    }

    if (!target) throw new Error('未能连接 Gemini page target');
    console.log(`3. 命中目标 Target: ${target.url}，等待页面初次加载...`);
    await new Promise(r => setTimeout(r, 4500));

    const ws = new WebSocket(target.webSocketDebuggerUrl);

    const cookies = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('CDP cookie timeout')), 10000);
      ws.onopen = () => {
        // 请求全域 cookies
        ws.send(JSON.stringify({
          id: 1,
          method: 'Network.getCookies',
          params: {
            urls: [
              'https://gemini.google.com',
              'https://google.com',
              'https://accounts.google.com'
            ]
          }
        }));
      };
      ws.onmessage = (e) => {
        const d = JSON.parse(e.data);
        if (d.id === 1) {
          clearTimeout(timer);
          resolve(d.result?.cookies || []);
        }
      };
      ws.onerror = reject;
    });

    console.log(`4. 获取到 ${cookies.length} 个解密 Cookies!`);
    const cookieMap = {};
    for (const c of cookies) cookieMap[c.name] = c.value;

    const psid = cookieMap['__Secure-1PSID'] || '';
    const psidts = cookieMap['__Secure-1PSIDTS'] || '';
    const sid = cookieMap['SID'] || '';
    const sapisid = cookieMap['SAPISID'] || cookieMap['__Secure-1PAPISID'] || '';

    console.log('   __Secure-1PSID:', psid ? psid.slice(0, 25) + '...' : '❌ 未找到');
    console.log('   __Secure-1PSIDTS:', psidts ? psidts.slice(0, 25) + '...' : '❌ 未找到');
    console.log('   SID:', sid ? sid.slice(0, 20) + '...' : '❌ 未找到');
    console.log('   SAPISID:', sapisid ? sapisid.slice(0, 20) + '...' : '❌ 未找到');

    // 提取 SNlM0e
    const wiz = await new Promise((resolve) => {
      const timer = setTimeout(() => resolve({}), 4000);
      ws.send(JSON.stringify({
        id: 2,
        method: 'Runtime.evaluate',
        params: {
          expression: `(() => ({
            snl: window.WIZ_global_data?.SNlM0e || '',
            bl: window.WIZ_global_data?.cfb2h || '',
            fsid: window.WIZ_global_data?.FdrFJe || ''
          }))()`,
          returnByValue: true
        }
      }));
      ws.onmessage = (e) => {
        const d = JSON.parse(e.data);
        if (d.id === 2) {
          clearTimeout(timer);
          resolve(d.result?.result?.value || {});
        }
      };
    });

    console.log('   SNlM0e:', wiz.snl ? wiz.snl.slice(0, 20) + '...' : '❌ 未获取');
    ws.close();

    return {
      success: !!psid,
      cookies: cookieMap,
      wiz
    };
  } finally {
    try { chromeProc.kill('SIGTERM'); } catch (_) {}
    try { execSync(`taskkill /F /PID ${chromeProc.pid} /T`, { stdio: 'ignore' }); } catch (_) {}
    try { fs.rmSync(TEMP_DIR, { recursive: true, force: true }); } catch (_) {}
  }
}

run()
  .then(res => console.log('\nFINAL RESULT:', res.success ? '🎉 提取成功' : '⚠️ 提取失败'))
  .catch(err => console.error('\nERR:', err));
