import fs from 'fs';
import path from 'path';
import { exec } from 'child_process';
import { promisify } from 'util';

const execAsync = promisify(exec);

const USER_DATA = 'C:\\Users\\a1634\\AppData\\Local\\Google\\Chrome\\User Data';
const CHROME_EXE = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const CONFIG_FILE = 'D:\\Study\\Vue-\\gemini引流站\\gemininixiang\\config_data.json';

const targetProfiles = [
  { dir: 'Profile 2', email: 'a16343589122@gmail.com', name: '固化' },
  { dir: 'Profile 6', email: 'mudavathnisu@gmail.com', name: 'Mudavath' },
  { dir: 'Profile 7', email: 'wsani3972@gmail.com', name: 'Wani' },
  { dir: 'Profile 8', email: 'stritzkekuiper@gmail.com', name: 'Stritzke' },
  { dir: 'Profile 9', email: 'correawillian228@gmail.com', name: 'Willian' },
  { dir: 'Profile 16', email: 'andradejosuelson534@gmail.com', name: '工作' },
  { dir: 'Profile 18', email: 'mdrangeh@gmail.com', name: 'Md' },
  { dir: 'Profile 19', email: 'sunnyvai777777@gmail.com', name: 'sunny' },
  { dir: 'Profile 20', email: '', name: 'CAN CONNOR' },
  { dir: 'Profile 22', email: 'adamangel184@gmail.com', name: 'Lan' },
  { dir: 'Profile 23', email: 'mariolse0627@gmail.com', name: 'Ly Hoa' },
  { dir: 'Profile 25', email: 'dawabxcoc@gmail.com', name: 'Dawab' },
  { dir: 'Profile 26', email: 'gotobcoc@gmail.com', name: 'Gotob' },
  { dir: 'Profile 27', email: 'jatakococ@gmail.com', name: 'Jatako' }
];

async function sleep(ms) {
  return new Promise(r => setTimeout(r, ms));
}

class CDPClient {
  constructor(wsUrl) {
    this.wsUrl = wsUrl;
    this.ws = null;
    this.msgId = 1;
    this.pending = new Map();
  }

  async connect() {
    return new Promise((resolve, reject) => {
      this.ws = new WebSocket(this.wsUrl);
      this.ws.onopen = () => resolve();
      this.ws.onerror = (e) => reject(e);
      this.ws.onmessage = (e) => {
        try {
          const data = JSON.parse(e.data);
          if (data.id && this.pending.has(data.id)) {
            const { resolve: res, reject: rej } = this.pending.get(data.id);
            this.pending.delete(data.id);
            if (data.error) rej(data.error);
            else res(data.result);
          }
        } catch (_) {}
      };
    });
  }

  async send(method, params = {}, sessionId = null) {
    const id = this.msgId++;
    const payload = { id, method, params };
    if (sessionId) payload.sessionId = sessionId;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify(payload));
    });
  }

  close() {
    if (this.ws) {
      try { this.ws.close(); } catch (_) {}
    }
  }
}

async function main() {
  console.log('========================================================');
  console.log('🚀 [CDP Profile Harvester] 13+ 账号全自动无感收割机启动');
  console.log('========================================================\n');

  // 1. 获取主 Chrome 调试信息
  const activePortFile = path.join(USER_DATA, 'DevToolsActivePort');
  if (!fs.existsSync(activePortFile)) {
    throw new Error('未找到 DevToolsActivePort 文件，请确认 Chrome 正在运行');
  }
  const [port, browserPath] = fs.readFileSync(activePortFile, 'utf8').trim().split('\n');
  const browserWsUrl = `ws://127.0.0.1:${port.trim()}${browserPath.trim()}`;
  console.log(`[CDP] 正在连接主 Chrome 调试端口 (${port.trim()})...`);

  const cdp = new CDPClient(browserWsUrl);
  await cdp.connect();
  console.log(`[CDP] ✅ 成功接入主 Chrome 调试通道！\n`);

  // 获取初始所有 pages，作为白名单避免误关
  const initTargets = await cdp.send('Target.getTargets');
  const baselineTargetIds = new Set((initTargets.targetInfos || []).map(t => t.targetId));
  console.log(`[CDP] 现有保留标签页总数: ${baselineTargetIds.size} (将受到绝对安全保护，严禁关闭)\n`);

  const collectedAccounts = [];

  // 2. 依次轮询处理各个目标 Profile
  for (let i = 0; i < targetProfiles.length; i++) {
    const p = targetProfiles[i];
    console.log(`--------------------------------------------------------`);
    console.log(`[${i + 1}/${targetProfiles.length}] 正在唤起 [${p.dir}] (${p.email || p.name})...`);

    // 唤起该 Profile 打开 gemini
    const cmd = `"${CHROME_EXE}" --profile-directory="${p.dir}" "https://gemini.google.com"`;
    exec(cmd);

    // 等待新标签页出现
    let newTarget = null;
    for (let retry = 0; retry < 12; retry++) {
      await sleep(800);
      const cur = await cdp.send('Target.getTargets');
      const candidates = (cur.targetInfos || []).filter(t => !baselineTargetIds.has(t.targetId) && t.type === 'page');
      if (candidates.length > 0) {
        newTarget = candidates[0];
        break;
      }
    }

    if (!newTarget) {
      console.log(`⚠️ [${p.dir}] 未能探测到新打开的标签页，跳过`);
      continue;
    }

    console.log(`  -> 成功捕获目标 Target (ID: ${newTarget.targetId.slice(0, 10)}...)`);

    try {
      // 附加到该 target
      const attachRes = await cdp.send('Target.attachToTarget', { targetId: newTarget.targetId, flatten: true });
      const sessionId = attachRes.sessionId;

      // 等待页面加载（让 Google 下发 Cookie 并渲染 DOM）
      await sleep(3500);

      // 获取当前所有明文 Cookies
      const cookieRes = await cdp.send('Network.getAllCookies', {}, sessionId);
      const cookies = cookieRes.cookies || [];

      // 提取 SNlM0e
      let snlm0e = "";
      try {
        const evalRes = await cdp.send('Runtime.evaluate', {
          expression: `(() => {
            const m = document.body ? document.body.innerHTML.match(/"SNlM0e":"([^"]+)"/) : null;
            if (m) return m[1];
            if (window.WIZ_global_data && window.WIZ_global_data.SNlM0e) return window.WIZ_global_data.SNlM0e;
            return "";
          })()`
        }, sessionId);
        snlm0e = evalRes.result?.value || "";
      } catch (_) {}

      // 整理 Cookie 字段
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
      const hsid = cookieMap['HSID'] || '';
      const ssid = cookieMap['SSID'] || '';
      const apisid = cookieMap['APISID'] || '';

      if (secure_1psid) {
        console.log(`  ✅ 成功采掘凭证! 1PSID: ${secure_1psid.slice(0, 20)}... | SNLM0E: ${snlm0e ? snlm0e.slice(0, 15) + '...' : '待自动保活'}`);
        collectedAccounts.push({
          user_name: p.email || p.name,
          profile_dir: p.dir,
          SNLM0E: snlm0e,
          SECURE_1PSID: secure_1psid,
          SECURE_1PSIDTS: secure_1psidts,
          SAPISID: sapisid,
          SID: sid,
          HSID: hsid,
          SSID: ssid,
          APISID: apisid,
          PUSH_ID: "feeds/default_push_id",
          FULL_COOKIE: fullCookieParts.join('; '),
          MODELS: [
            "gemini-3.5-flash-lite",
            "gemini-3.8-flash",
            "gemini-3.8-flash-thinking",
            "gemini-3.1-pro",
            "gemini-4-argon"
          ],
          MODEL_IDS: {
            "flash_lite": "8c46e95b1a07cecc",
            "flash": "56fdd199312815e2",
            "pro": "e6fa609c3fa255c0",
            "argon": "95a4c0abcba24364"
          }
        });
      } else {
        console.log(`  ⚪ 该 Profile 未提取到 __Secure-1PSID (可能未在此站点保持登录态)`);
      }

    } catch (err) {
      console.log(`  ❌ 提取过程异常: ${err.message}`);
    } finally {
      // 优雅关闭该临时标签页，恢复用户干净桌面
      try {
        await cdp.send('Target.closeTarget', { targetId: newTarget.targetId });
        console.log(`  🧹 已关闭临时标签页`);
      } catch (_) {}
    }

    await sleep(1000);
  }

  cdp.close();

  console.log(`\n========================================================`);
  console.log(`🎉 批量采集完成！共成功收割 ${collectedAccounts.length} 个活跃有效账号`);
  console.log(`========================================================\n`);

  if (collectedAccounts.length === 0) {
    console.log('未采掘到新凭证，保持现有配置。');
    return;
  }

  // 3. 读取并合并至 config_data.json
  let existing = [];
  if (fs.existsSync(CONFIG_FILE)) {
    try {
      existing = JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8'));
      if (!Array.isArray(existing)) existing = [existing];
    } catch (_) {}
  }

  const existing1PSIDs = new Set(existing.map(a => a.SECURE_1PSID));
  let addedCount = 0;
  for (const acc of collectedAccounts) {
    if (!existing1PSIDs.has(acc.SECURE_1PSID)) {
      existing.push(acc);
      existing1PSIDs.add(acc.SECURE_1PSID);
      addedCount++;
    }
  }

  fs.writeFileSync(CONFIG_FILE, JSON.stringify(existing, null, 2), 'utf8');
  console.log(`[Persistence] ✅ 账号持久化落盘完毕: 现有账号数 ${existing.length} (新增 ${addedCount} 个)`);

  // 4. 通知 Pulse 重启 8300
  try {
    console.log(`[Pulse] 正在通知 Pulse 热重启 8300 账号池...`);
    const resp = await fetch('http://localhost:3600/api/aistudio/restart', { method: 'POST' });
    const rdata = await resp.json();
    console.log(`[Pulse] ✅ 8300 热重载成功:`, rdata);
  } catch (err) {
    console.log(`[Pulse] 热重载请求失败:`, err.message);
  }
}

main().catch(console.error);
