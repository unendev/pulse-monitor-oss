const fs = require('fs');

async function main() {
  const cfg = JSON.parse(fs.readFileSync('D:/Study/Vue-/gemini引流站/gemininixiang/config_data.json', 'utf8'))[0];
  const resp = await fetch('https://gemini.google.com/app', {
    headers: {
      Cookie: cfg.FULL_COOKIE,
      'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
      'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
      'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8'
    }
  });
  console.log('Status:', resp.status, 'URL:', resp.url);
  const html = await resp.text();
  const m_snl = html.match(/"SNlM0e":"([^"]+)"/);
  console.log('Extracted SNlM0e:', m_snl ? m_snl[1] : 'NOT FOUND');
  const m_bl = html.match(/"cfb2h":"([^"]+)"/);
  console.log('Extracted bl:', m_bl ? m_bl[1] : 'NOT FOUND');
  const m_fsid = html.match(/"FdrFJe":"([^"]+)"/);
  console.log('Extracted f_sid:', m_fsid ? m_fsid[1] : 'NOT FOUND');
}

main().catch(console.error);
