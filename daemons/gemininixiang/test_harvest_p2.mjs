import fs from 'fs';
import path from 'path';
import { spawn, execSync } from 'child_process';

const CHROME_EXE = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const USER_DATA = 'C:\\Users\\a1634\\AppData\\Local\\Google\\Chrome\\User Data';
const port = 9226;

async function testProfile(profileName) {
  console.log(`🚀 启动 [${profileName}] 原生 UserData 测试...`);

  const chromeProc = spawn(CHROME_EXE, [
    `--user-data-dir=${USER_DATA}`,
    `--profile-directory=${profileName}`,
    `--remote-debugging-port=${port}`,
    '--headless=new',
    '--disable-gpu',
    '--no-first-run',
    '--no-default-browser-check',
    'https://gemini.google.com/app'
  ]);

  console.log(`无头 Chrome 已拉起 (PID: ${chromeProc.pid})，等待 CDP...`);

  try {
    let targets = null;
    for (let i = 0; i < 20; i++) {
      await new Promise(r => setTimeout(r, 600));
      try {
        const res = await fetch(`http://127.0.0.1:${port}/json`);
        if (res.ok) {
          targets = await res.json();
          break;
        }
      } catch (_) {}
    }

    if (!targets) throw new Error('CDP 未就绪');
    console.log(`CDP 发现 ${targets.length} 个 targets`);

    const pageTarget = targets.find(t => t.type === 'page' && t.url.includes('gemini.google.com')) || targets.find(t => t.type === 'page');
    if (!pageTarget || !pageTarget.webSocketDebuggerUrl) throw new Error('未找到 Gemini 页面');

    console.log(`命中 Target: ${pageTarget.url}`);
    await new Promise(r => setTimeout(r, 4000));

    const ws = new WebSocket(pageTarget.webSocketDebuggerUrl);
    const cookies = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('获取 Cookie 超时')), 8000);
      ws.onopen = () => {
        ws.send(JSON.stringify({ id: 1, method: 'Network.getAllCookies' }));
      };
      ws.onmessage = (e) => {
        const msg = JSON.parse(e.data);
        if (msg.id === 1) {
          clearTimeout(timer);
          resolve(msg.result?.cookies || []);
        }
      };
      ws.onerror = (e) => reject(e);
    });

    console.log(`获取到 ${cookies.length} 个 Cookies!`);
    const cookieMap = {};
    for (const c of cookies) cookieMap[c.name] = c.value;

    const psid = cookieMap['__Secure-1PSID'];
    const psidts = cookieMap['__Secure-1PSIDTS'];
    console.log(`__Secure-1PSID: ${psid ? psid.slice(0, 25) + '...' : '未登录'}`);
    console.log(`__Secure-1PSIDTS: ${psidts ? psidts.slice(0, 25) + '...' : '无'}`);

    // 获取 SNlM0e
    const snlm0e = await new Promise((resolve) => {
      const timer = setTimeout(() => resolve(''), 3000);
      ws.send(JSON.stringify({
        id: 2,
        method: 'Runtime.evaluate',
        params: {
          expression: `(() => {
            const m = document.body ? document.body.innerHTML.match(/"SNlM0e":"([^"]+)"/) : null;
            if (m) return m[1];
            if (window.WIZ_global_data && window.WIZ_global_data.SNlM0e) return window.WIZ_global_data.SNlM0e;
            return "";
          })()`
        }
      }));
      ws.onmessage = (e) => {
        const msg = JSON.parse(e.data);
        if (msg.id === 2) {
          clearTimeout(timer);
          resolve(msg.result?.result?.value || '');
        }
      };
    });

    console.log(`SNlM0e: ${snlm0e ? snlm0e.slice(0, 20) + '...' : '无'}`);
    ws.close();

    return { success: !!psid, psid, psidts, snlm0e };
  } finally {
    try { chromeProc.kill('SIGTERM'); } catch (_) {}
    try { execSync(`taskkill /F /PID ${chromeProc.pid} /T`, { stdio: 'ignore' }); } catch (_) {}
  }
}

testProfile('Profile 2')
  .then(res => console.log('TEST RESULT:', res))
  .catch(err => console.error('TEST ERR:', err));
