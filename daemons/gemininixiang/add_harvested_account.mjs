import fs from 'fs';
import path from 'path';

const reqFile = 'C:\\Users\\a1634\\.gemini\\antigravity\\brain\\c3911b7b-30f8-471b-8cab-1975c986e8d0\\.system_generated\\steps\\14452\\output.txt';
const configFile = 'D:\\Study\\Vue-\\gemini引流站\\gemininixiang\\config_data.json';

const content = fs.readFileSync(reqFile, 'utf8');
const cookieLine = content.split('\n').find(l => l.startsWith('- cookie:'));
if (!cookieLine) throw new Error('未找到 cookie 行');

const fullCookie = cookieLine.slice('- cookie:'.length).trim();
const pairs = fullCookie.split(';').map(p => p.trim());
const cookieMap = {};
for (const p of pairs) {
  const eq = p.indexOf('=');
  if (eq !== -1) {
    const k = p.slice(0, eq).trim();
    const v = p.slice(eq + 1).trim();
    cookieMap[k] = v;
  }
}

const secure1psid = cookieMap['__Secure-1PSID'];
const secure1psidts = cookieMap['__Secure-1PSIDTS'];
const sapisid = cookieMap['SAPISID'] || cookieMap['__Secure-1PAPISID'];
const sid = cookieMap['SID'];
const hsid = cookieMap['HSID'];
const ssid = cookieMap['SSID'];
const apisid = cookieMap['APISID'];

console.log('✅ 提取到凭据:');
console.log('  __Secure-1PSID:', secure1psid ? secure1psid.slice(0, 30) + '...' : '无');
console.log('  __Secure-1PSIDTS:', secure1psidts ? secure1psidts.slice(0, 30) + '...' : '无');
console.log('  SID:', sid ? sid.slice(0, 20) + '...' : '无');

// 读取现有 config_data.json
let accounts = [];
if (fs.existsSync(configFile)) {
  accounts = JSON.parse(fs.readFileSync(configFile, 'utf8'));
}

const newAccount = {
  user_name: "a16343589122@gmail.com",
  profile_dir: "Profile 2",
  alias: "历史固化 (Google One)",
  SNLM0E: "AIaPT3MCGwuiKlnoY7YNeWMILA4c:1791975835962",
  SECURE_1PSID: secure1psid,
  SECURE_1PSIDTS: secure1psidts,
  SAPISID: sapisid,
  SID: sid,
  HSID: hsid,
  SSID: ssid,
  APISID: apisid,
  PUSH_ID: "feeds/default_push_id",
  FULL_COOKIE: fullCookie,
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
};

// 查找是否已有该账号，有则更新，无则追加
const existIdx = accounts.findIndex(a => a.user_name === newAccount.user_name || a.SECURE_1PSID === newAccount.SECURE_1PSID);
if (existIdx !== -1) {
  accounts[existIdx] = { ...accounts[existIdx], ...newAccount };
  console.log(`🔄 更新已有账号 [${existIdx}] (${newAccount.user_name})`);
} else {
  accounts.push(newAccount);
  console.log(`➕ 新增账号 [${accounts.length - 1}] (${newAccount.user_name})`);
}

fs.writeFileSync(configFile, JSON.stringify(accounts, null, 2), 'utf8');
console.log(`🎉 账号落盘完毕，当前账号池总数: ${accounts.length}`);
