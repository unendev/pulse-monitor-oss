import fs from 'fs';
import path from 'path';
import { spawn } from 'child_process';

const CHROME_EXE = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const USER_DATA = 'C:\\Users\\a1634\\AppData\\Local\\Google\\Chrome\\User Data';
const TEMP_BASE = 'C:\\Users\\a1634\\AppData\\Local\\Temp';

async function harvestProfile(profileName) {
  console.log(`\n========================================`);
  console.log(`🚀 开始探测并提取 [${profileName}]...`);
  console.log(`========================================`);

  const isolatedDir = path.join(TEMP_BASE, `Chrome_Harvest_${profileName.replace(/\s+/g, '_')}`);
  if (fs.existsSync(isolatedDir)) {
    try { fs.rmSync(isolatedDir, { recursive: true, force: true }); } catch (_) {}
  }
  fs.mkdirSync(isolatedDir, { recursive: true });

  // 1. 拷贝 Local State
  fs.copyFileSync(path.join(USER_DATA, 'Local State'), path.join(isolatedDir, 'Local State'));

  // 2. 拷贝目标 Profile
  const srcP = path.join(USER_DATA, profileName);
  const dstP = path.join(isolatedDir, profileName);
  fs.cpSync(srcP, dstP, {
    recursive: true,
    filter: (src) => !src.includes('Cache') && !src.includes('Media')
  });

  console.log(`[1/4] 隔离环境就绪: ${isolatedDir}`);

  // 3. 启动独立无头 Chrome
  const port = 9225;
  const chromeProc = spawn(CHROME_EXE, [
    `--user-data-dir=${isolatedDir}`,
    `--profile-directory=${profileName}`,
    `--remote-debugging-port=${port}`,
    '--headless=new',
    '--disable-gpu',
    '--no-first-run',
    '--no-default-browser-check',
    'https://gemini.google.com'
  ]);

  console.log(`[2/4] 无头 Chrome 已拉起 (PID: ${chromeProc.pid}, 端口: ${port})`);

  try {
    // 轮询等待 CDP 就绪
    let targets = null;
    for (let i = 0; i < 15; i++) {
      await new Promise(r => setTimeout(r, 800));
      try {
        const res = await fetch(`http://127.0.0.1:${port}/json`);
        if (res.ok) {
          targets = await res.json();
          break;
        }
      } catch (_) {}
    }

    if (!targets || targets.length === 0) {
      throw new Error('CDP 端口响应超时或无可用 Target');
    }

    const pageTarget = targets.find(t => t.type === 'page' && t.url.includes('gemini.google.com')) || targets.find(t => t.type === 'page');
    if (!pageTarget || !pageTarget.webSocketDebuggerUrl) {
      throw new Error('未找到包含 webSocketDebuggerUrl 的页面 Target');
    }

    console.log(`[3/4] 成功定位 Gemini 标签页: ${pageTarget.url}`);

    // 等待页面稍微加载
    await new Promise(r => setTimeout(r, 3500));

    // 4. 通过 WebSocket 与 CDP 交互获取明文 Cookies
    const ws = new WebSocket(pageTarget.webSocketDebuggerUrl);

    const cookies = await new Promise((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error('CDP 通信超时')), 10000);

      ws.onopen = () => {
        ws.send(JSON.stringify({
          id: 1,
          method: 'Network.getAllCookies'
        }));
      };

      ws.onmessage = (event) => {
        try {
          const msg = JSON.parse(event.data);
          if (msg.id === 1 && msg.result) {
            clearTimeout(timeout);
            resolve(msg.result.cookies || []);
          }
        } catch (e) {
          reject(e);
        }
      };

      ws.onerror = (err) => {
        clearTimeout(timeout);
        reject(err);
      };
    });

    console.log(`[4/4] 成功提取到 ${cookies.length} 个解密 Cookies!`);

    // 格式化关键 Cookies
    const cookieMap = {};
    const fullCookieParts = [];
    for (const c of cookies) {
      cookieMap[c.name] = c.value;
      fullCookieParts.push(`${c.name}=${c.value}`);
    }

    const secure_1psid = cookieMap['__Secure-1PSID'] || '';
    const secure_1psidts = cookieMap['__Secure-1PSIDTS'] || '';
    const sapisid = cookieMap['SAPISID'] || cookieMap['__Secure-1PAPISID'] || '';
    const sid = cookieMap['SID'] || '';

    console.log(`  -> __Secure-1PSID: ${secure_1psid ? secure_1psid.slice(0, 20) + '...' : '未找到'}`);
    console.log(`  -> __Secure-1PSIDTS: ${secure_1psidts ? secure_1psidts.slice(0, 20) + '...' : '未找到'}`);
    console.log(`  -> SAPISID: ${sapisid ? sapisid.slice(0, 15) + '...' : '未找到'}`);

    ws.close();

    return {
      success: !!secure_1psid,
      profile: profileName,
      SECURE_1PSID: secure_1psid,
      SECURE_1PSIDTS: secure_1psidts,
      SAPISID: sapisid,
      SID: sid,
      FULL_COOKIE: fullCookieParts.join('; ')
    };

  } finally {
    try {
      chromeProc.kill();
    } catch (_) {}
    try {
      fs.rmSync(isolatedDir, { recursive: true, force: true });
    } catch (_) {}
  }
}

harvestProfile('Profile 16')
  .then(res => {
    console.log('\n=== 最终采集结果 ===');
    console.log(JSON.stringify(res, null, 2));
    process.exit(0);
  })
  .catch(err => {
    console.error('采集失败:', err);
    process.exit(1);
  });
