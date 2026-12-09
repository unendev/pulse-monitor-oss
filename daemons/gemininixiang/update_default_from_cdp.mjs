import fs from 'fs';
import path from 'path';

const USER_DATA = 'C:\\Users\\a1634\\AppData\\Local\\Google\\Chrome\\User Data';
const activePortFile = path.join(USER_DATA, 'DevToolsActivePort');
const [port, browserPath] = fs.readFileSync(activePortFile, 'utf8').trim().split('\n');
const browserWsUrl = `ws://127.0.0.1:${port.trim()}${browserPath.trim()}`;

const ws = new WebSocket(browserWsUrl);

let targetCookies = null;
let targetWiz = null;

ws.onopen = async () => {
  ws.send(JSON.stringify({ id: 1, method: 'Target.getTargets' }));
};

ws.onmessage = async (e) => {
  const d = JSON.parse(e.data);
  if (d.id === 1) {
    const page = (d.result.targetInfos || []).find(t => t.url && t.url.includes('gemini.google.com'));
    if (!page) {
      console.error('未找到 Gemini 标签页');
      process.exit(1);
    }
    ws.send(JSON.stringify({
      id: 2,
      method: 'Target.attachToTarget',
      params: { targetId: page.targetId, flatten: true }
    }));
  } else if (d.id === 2) {
    const sessionId = d.result.sessionId;
    ws.send(JSON.stringify({
      id: 3,
      sessionId,
      method: 'Network.getCookies',
      params: { urls: ['https://gemini.google.com'] }
    }));
    ws.send(JSON.stringify({
      id: 4,
      sessionId,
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
  } else if (d.id === 3) {
    targetCookies = d.result.cookies || [];
    checkDone();
  } else if (d.id === 4) {
    targetWiz = d.result.result?.value || {};
    checkDone();
  }
};

function checkDone() {
  if (targetCookies && targetWiz) {
    const cookieMap = {};
    const fullCookieParts = [];
    for (const c of targetCookies) {
      cookieMap[c.name] = c.value;
      fullCookieParts.push(`${c.name}=${c.value}`);
    }
    const cfgPath = 'D:\\Study\\Vue-\\gemini引流站\\gemininixiang\\config_data.json';
    const cfg = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));

    // Clean up Account 1 (Profile 16) if its FULL_COOKIE is bloated
    if (cfg[1] && cfg[1].FULL_COOKIE && cfg[1].FULL_COOKIE.length > 5000) {
      console.log('正在清洗 Profile 16 过大的 Cookie (原大小 ' + cfg[1].FULL_COOKIE.length + ' 字节)...');
      // 只保留 google.com 相关必须 cookie
      const p16Parts = [];
      if (cfg[1].SECURE_1PSID) p16Parts.push(`__Secure-1PSID=${cfg[1].SECURE_1PSID}`);
      if (cfg[1].SECURE_1PSIDTS) p16Parts.push(`__Secure-1PSIDTS=${cfg[1].SECURE_1PSIDTS}`);
      if (cfg[1].SAPISID) p16Parts.push(`SAPISID=${cfg[1].SAPISID}`);
      if (cfg[1].SID) p16Parts.push(`SID=${cfg[1].SID}`);
      cfg[1].FULL_COOKIE = p16Parts.join('; ');
    }

    cfg[0].SNLM0E = targetWiz.snl || cfg[0].SNLM0E;
    cfg[0].SECURE_1PSID = cookieMap['__Secure-1PSID'] || cfg[0].SECURE_1PSID;
    cfg[0].SECURE_1PSIDTS = cookieMap['__Secure-1PSIDTS'] || cfg[0].SECURE_1PSIDTS;
    cfg[0].SAPISID = cookieMap['SAPISID'] || cfg[0].SAPISID;
    cfg[0].SID = cookieMap['SID'] || cfg[0].SID;
    cfg[0].HSID = cookieMap['HSID'] || cfg[0].HSID;
    cfg[0].SSID = cookieMap['SSID'] || cfg[0].SSID;
    cfg[0].FULL_COOKIE = fullCookieParts.join('; ');

    fs.writeFileSync(cfgPath, JSON.stringify(cfg, null, 2), 'utf8');
    console.log('✅ Default 账号与 Profile 16 凭证已全部同步与清洗完毕！');
    console.log('SNLM0E:', cfg[0].SNLM0E);
    console.log('1PSIDTS:', cfg[0].SECURE_1PSIDTS);
    ws.close();
    process.exit(0);
  }
}
