import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { execFile } from 'child_process';
import { promisify } from 'util';

const execFileAsync = promisify(execFile);
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const BASE_DIR = path.resolve(__dirname, '..');
const DB_PATH = path.join(BASE_DIR, 'data', 'orders.db');
const PYTHON_PATH = 'd:\\Study\\Vue-\\wxbot\\.venv\\Scripts\\python.exe';

/**
 * 查询最近派单记录列表 (支持天数过滤，默认近 7 天)
 */
export async function getRecentOrders(days = 7, limit = 50) {
  if (!fs.existsSync(DB_PATH)) {
    return [];
  }

  const queryScript = `
import sqlite3, json, sys
if hasattr(sys.stdout, 'reconfigure'):
    sys.stdout.reconfigure(encoding='utf-8')
conn = sqlite3.connect(r'${DB_PATH}', timeout=5.0)
conn.execute("PRAGMA journal_mode = WAL;")
conn.execute("PRAGMA busy_timeout = 5000;")
cursor = conn.cursor()
cursor.execute('''
    SELECT id, rawid, group_id, group_name, sender_name, title,
           summary_text, word_text, image_files, doc_files,
           analysis_json, status, created_at, order_seq
    FROM orders
    WHERE datetime(created_at) >= datetime('now', '-${days} days', 'localtime')
    ORDER BY id DESC
    LIMIT ${limit}
''')
rows = cursor.fetchall()
result = []
for r in rows:
    result.append({
        'id': r[0],
        'rawid': r[1],
        'group_id': r[2],
        'group_name': r[3],
        'sender_name': r[4],
        'title': r[5],
        'summary_text': r[6],
        'word_text': r[7],
        'image_files': json.loads(r[8]) if r[8] else [],
        'doc_files': json.loads(r[9]) if r[9] else [],
        'analysis': json.loads(r[10]) if r[10] else {},
        'status': r[11] if len(r) > 11 else 'success',
        'created_at': r[12] if len(r) > 12 else r[11],
        'order_seq': r[13] if len(r) > 13 else None
    })
print(json.dumps(result, ensure_ascii=False))
`;

  try {
    const { stdout } = await execFileAsync(PYTHON_PATH, ['-c', queryScript], {
      windowsHide: true,
      encoding: 'utf-8',
      env: { ...process.env, PYTHONIOENCODING: 'utf-8' },
      maxBuffer: 10 * 1024 * 1024
    });
    return JSON.parse(stdout.trim() || '[]');
  } catch (err) {
    console.error('[OrdersProvider Error]:', err.message);
    return [];
  }
}

/**
 * 统计派单概况 (今日单量、近7天总单量)
 */
export async function getOrderStats() {
  if (!fs.existsSync(DB_PATH)) {
    return { todayCount: 0, weekCount: 0, totalCount: 0 };
  }

  const queryScript = `
import sqlite3, json, sys
if hasattr(sys.stdout, 'reconfigure'):
    sys.stdout.reconfigure(encoding='utf-8')
conn = sqlite3.connect(r'${DB_PATH}', timeout=5.0)
conn.execute("PRAGMA journal_mode = WAL;")
conn.execute("PRAGMA busy_timeout = 5000;")
cursor = conn.cursor()
cursor.execute("SELECT COUNT(*) FROM orders WHERE date(created_at) = date('now', 'localtime')")
today = cursor.fetchone()[0]
cursor.execute("SELECT COUNT(*) FROM orders WHERE datetime(created_at) >= datetime('now', '-7 days', 'localtime')")
week = cursor.fetchone()[0]
cursor.execute("SELECT COUNT(*) FROM orders")
total = cursor.fetchone()[0]
print(json.dumps({'todayCount': today, 'weekCount': week, 'totalCount': total}))
`;

  try {
    const { stdout } = await execFileAsync(PYTHON_PATH, ['-c', queryScript], {
      windowsHide: true,
      encoding: 'utf-8',
      env: { ...process.env, PYTHONIOENCODING: 'utf-8' }
    });
    return JSON.parse(stdout.trim() || '{}');
  } catch (err) {
    return { todayCount: 0, weekCount: 0, totalCount: 0 };
  }
}
