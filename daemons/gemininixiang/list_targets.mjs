import fs from 'fs';
import path from 'path';

const USER_DATA = 'C:\\Users\\a1634\\AppData\\Local\\Google\\Chrome\\User Data';
const activePortFile = path.join(USER_DATA, 'DevToolsActivePort');
const [port, browserPath] = fs.readFileSync(activePortFile, 'utf8').trim().split('\n');
const browserWsUrl = `ws://127.0.0.1:${port.trim()}${browserPath.trim()}`;

const ws = new WebSocket(browserWsUrl);
ws.onopen = () => {
  ws.send(JSON.stringify({ id: 1, method: 'Target.getTargets' }));
};
ws.onmessage = (e) => {
  const d = JSON.parse(e.data);
  if (d.id === 1) {
    const list = d.result.targetInfos || [];
    console.log('Total targets in CDP:', list.length);
    list.filter(t => t.type === 'page').forEach(t => console.log('Page:', t.targetId, t.url, t.title));
    ws.close();
    process.exit(0);
  }
};
ws.onerror = (e) => {
  console.error('WS Error:', e.message);
  process.exit(1);
};
