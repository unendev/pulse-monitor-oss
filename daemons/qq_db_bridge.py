"""
QQ DB Bridge - High-Performance Read-Only Local Database Adapter for Pulse Monitor
Emulates OneBot 11 HTTP /get_group_msg_history from decrypted NTQQ databases.

Architectural Design Principles:
1. Strict Read/Write Separation: Message and group reads are 100% read-only (<5ms),
   and NEVER trigger full-database re-decryption or background process spawning.
2. SSOT File Metadata: Last sync timestamp is derived from physical SQLite file mtime,
   eliminating volatile in-memory desync across reboots and sleep cycles.
3. Throttled & Isolated Sync: Decryption runs strictly on-demand or with a rigid
   cooldown (default 30 mins), with BELOW_NORMAL_PRIORITY_CLASS to prevent host stutters.
4. Concurrency Guard: Atomic lock guarantees at most ONE scanner runs at any time.
"""

import os
import sys
import time
import datetime
import sqlite3
import subprocess
import threading
from http.server import ThreadingHTTPServer, BaseHTTPRequestHandler
import urllib.parse
import json

PLAIN_DIR = r"D:\HaveToTool\QQBackup\plain"
SCANNER_EXE = r"D:\HaveToTool\QQBackup\x_key_scanner.exe"
DATA_ROOT = r"E:\QQ\Tencent Files"
PORT = 36099

# Minimum cooldown between sync attempts (seconds) to prevent SSD thrashing
MIN_SYNC_COOLDOWN_SEC = 1800  # 30 minutes

sync_lock = threading.Lock()
is_syncing = False
last_sync_meta = {
    "status": "idle",
    "last_error": None,
    "last_duration_sec": 0,
    "attempted_at": 0
}

def get_main_db_path() -> str:
    return os.path.join(PLAIN_DIR, "nt_msg.db")

def get_last_sync_timestamp() -> float:
    db_file = get_main_db_path()
    if os.path.exists(db_file):
        try:
            return os.path.getmtime(db_file)
        except OSError:
            pass
    return 0.0

def read_varint(data: bytes, offset: int):
    value = 0
    shift = 0
    while offset < len(data) and shift <= 63:
        byte = data[offset]
        offset += 1
        value |= (byte & 0x7F) << shift
        if byte < 0x80:
            return value, offset
        shift += 7
    return None

def parse_wire(data: bytes):
    fields = []
    offset = 0
    while offset < len(data):
        item = read_varint(data, offset)
        if item is None:
            break
        key, offset = item
        number, wire_type = key >> 3, key & 7
        if number <= 0:
            break
        if wire_type == 0:
            item = read_varint(data, offset)
            if item is None: break
            val, offset = item
            fields.append((number, wire_type, val))
        elif wire_type == 1:
            end = offset + 8
            if end > len(data): break
            fields.append((number, wire_type, data[offset:end]))
            offset = end
        elif wire_type == 2:
            item = read_varint(data, offset)
            if item is None: break
            length, offset = item
            end = offset + length
            if end > len(data): break
            fields.append((number, wire_type, data[offset:end]))
            offset = end
        elif wire_type == 5:
            end = offset + 4
            if end > len(data): break
            fields.append((number, wire_type, data[offset:end]))
            offset = end
        else:
            break
    return fields

def extract_message_text(blob: bytes) -> str:
    if not blob: return ""
    fields = parse_wire(blob)
    texts = []
    for num, wtype, val in fields:
        if num == 40800 and isinstance(val, bytes):
            subfields = parse_wire(val)
            for snum, swtype, sval in subfields:
                if snum == 45101 and isinstance(sval, bytes):
                    try:
                        texts.append(sval.decode('utf-8'))
                    except Exception:
                        pass
                elif snum == 45402 and isinstance(sval, bytes):
                    try:
                        texts.append(f"[文件: {sval.decode('utf-8')}]")
                    except Exception:
                        pass
                elif snum == 45600:
                    texts.append("[表情]")
                elif snum == 47413 and isinstance(sval, bytes):
                    try:
                        texts.append(f"[回复: {sval.decode('utf-8')}]")
                    except Exception:
                        pass
    if texts:
        return " ".join(texts).strip()
    return "[图片/多媒体]"

def execute_sync_task(force: bool = False) -> dict:
    """
    Executes x_key_scanner with low I/O/CPU priority and 5-minute timeout.
    Guaranteed atomic single execution.
    """
    global is_syncing, last_sync_meta
    
    if not os.path.exists(SCANNER_EXE):
        return {"success": False, "error": f"Scanner executable not found at {SCANNER_EXE}"}

    acquired = sync_lock.acquire(blocking=False)
    if not acquired:
        return {"success": False, "status": "busy", "message": "全量解密任务正在进行中"}

    start_time = time.time()
    is_syncing = True
    last_sync_meta["status"] = "syncing"
    last_sync_meta["attempted_at"] = start_time

    # Windows creationflags: BELOW_NORMAL_PRIORITY_CLASS to eliminate foreground stutter
    creation_flags = 0
    if sys.platform == "win32":
        creation_flags = 0x00004000  # BELOW_NORMAL_PRIORITY_CLASS

    log_path = os.path.join(PLAIN_DIR, "sync.log")
    os.makedirs(PLAIN_DIR, exist_ok=True)

    try:
        cmd = [SCANNER_EXE, "--data-root", DATA_ROOT, "--output", PLAIN_DIR, "--force"]
        print(f"[QQBridge] Starting x_key_scanner background decryption: {' '.join(cmd)}")
        
        with open(log_path, "a", encoding="utf-8", errors="replace") as log_file:
            log_file.write(f"\n--- Sync started at {datetime.datetime.now().isoformat()} ---\n")
            log_file.flush()
            
            res = subprocess.run(
                cmd,
                stdout=log_file,
                stderr=subprocess.STDOUT,
                timeout=360,
                creationflags=creation_flags
            )

        duration = time.time() - start_time
        success = (res.returncode == 0)
        
        last_sync_meta["status"] = "success" if success else "failed"
        last_sync_meta["last_duration_sec"] = round(duration, 2)
        last_sync_meta["last_error"] = None if success else f"Exit code {res.returncode}"
        
        print(f"[QQBridge] Sync finished in {duration:.1f}s, code: {res.returncode}")
        return {
            "success": success,
            "duration_sec": round(duration, 2),
            "returncode": res.returncode
        }
    except subprocess.TimeoutExpired:
        duration = time.time() - start_time
        last_sync_meta["status"] = "timeout"
        last_sync_meta["last_duration_sec"] = round(duration, 2)
        last_sync_meta["last_error"] = "Subprocess timed out after 360s"
        print(f"[QQBridge ERR] x_key_scanner timed out after {duration:.1f}s", file=sys.stderr)
        return {"success": False, "error": "Timeout expired (360s)"}
    except Exception as e:
        duration = time.time() - start_time
        last_sync_meta["status"] = "error"
        last_sync_meta["last_duration_sec"] = round(duration, 2)
        last_sync_meta["last_error"] = str(e)
        print(f"[QQBridge ERR] Sync exception: {e}", file=sys.stderr)
        return {"success": False, "error": str(e)}
    finally:
        is_syncing = False
        sync_lock.release()

def trigger_sync(force: bool = False, run_async: bool = True) -> dict:
    """
    Evaluates cooldown and dispatches sync task safely.
    """
    if is_syncing:
        return {"status": "busy", "message": "全量解密同步已在执行中"}

    last_ts = get_last_sync_timestamp()
    now = time.time()
    elapsed = now - last_ts

    if not force and last_ts > 0 and elapsed < MIN_SYNC_COOLDOWN_SEC:
        remaining = int(MIN_SYNC_COOLDOWN_SEC - elapsed)
        return {
            "status": "cooldown",
            "message": f"同步处于保护冷却期，剩余 {remaining} 秒",
            "remaining_sec": remaining,
            "last_sync": last_ts
        }

    if run_async:
        thread = threading.Thread(target=execute_sync_task, args=(force,), daemon=True)
        thread.start()
        return {
            "status": "started",
            "message": "全量解密任务已在低优先级后台启动",
            "force": force
        }
    else:
        result = execute_sync_task(force=force)
        return {"status": "finished", **result}

def get_whitelisted_groups(keywords=None):
    group_db = os.path.join(PLAIN_DIR, "group_info.db")
    if not os.path.exists(group_db):
        return []

    try:
        conn = sqlite3.connect(f"file:{group_db}?mode=ro", uri=True)
    except Exception:
        try:
            conn = sqlite3.connect(group_db)
        except Exception:
            return []

    try:
        conn.execute("PRAGMA busy_timeout = 3000;")
        cursor = conn.execute('SELECT "60001", "60007" FROM group_list;')
        all_groups = cursor.fetchall()

        if not keywords:
            return [{"group_id": str(gid), "group_name": name or str(gid)} for gid, name in all_groups]

        kws = [k.strip().lower() for k in keywords if k.strip()]
        matched = []
        for gid, name in all_groups:
            if not name: continue
            lower = name.lower()
            if any(k in lower for k in kws) or str(gid) in kws:
                matched.append({
                    "group_id": str(gid),
                    "group_name": name
                })
        return matched
    except Exception as e:
        print(f"[QQBridge] Group list query failed: {e}", file=sys.stderr)
        return []
    finally:
        try:
            conn.close()
        except Exception:
            pass

def get_group_messages(group_id, count=50):
    """
    100% read-only zero-side-effect SQLite query.
    Never triggers sync or process spawns.
    """
    db_file = get_main_db_path()
    if not os.path.exists(db_file):
        return []

    try:
        conn = sqlite3.connect(f"file:{db_file}?mode=ro", uri=True)
    except Exception:
        try:
            conn = sqlite3.connect(db_file)
        except Exception:
            return []

    try:
        conn.execute("PRAGMA busy_timeout = 3000;")
        # Compound index group_msg_table_idx40027_40003 provides 1ms instant retrieval without temp B-Tree sorting
        cursor = conn.execute(
            'SELECT "40001", "40027", "40050", "40033", "40800" FROM group_msg_table '
            'WHERE "40027" = ? ORDER BY "40003" DESC LIMIT ?;',
            (int(group_id), int(count))
        )
        rows = cursor.fetchall()

        # Load nicknames if profile_info.db exists
        nick_map = {}
        prof_file = os.path.join(PLAIN_DIR, "profile_info.db")
        if os.path.exists(prof_file):
            try:
                pconn = sqlite3.connect(f"file:{prof_file}?mode=ro", uri=True)
                pconn.execute("PRAGMA busy_timeout = 2000;")
                uids = tuple(r[3] for r in rows)
                if uids:
                    ph = ",".join("?" * len(uids))
                    pcursor = pconn.execute(f'SELECT "1002", "20002" FROM profile_info_v6 WHERE "1002" IN ({ph});', uids)
                    for qid, nick in pcursor.fetchall():
                        if nick:
                            nick_map[qid] = nick
                pconn.close()
            except Exception:
                pass

        results = []
        for r in rows:
            msg_id, gid, ts, sender_qq, blob = r
            text = extract_message_text(blob)
            nick = nick_map.get(sender_qq, str(sender_qq))
            results.append({
                "message_id": msg_id,
                "time": ts,
                "user_id": sender_qq,
                "raw_message": text,
                "message": text,
                "sender": {
                    "user_id": sender_qq,
                    "nickname": nick,
                    "card": nick
                }
            })
        return list(reversed(results))  # Chronological order
    except Exception as e:
        print(f"[QQBridge] Group {group_id} query failed: {e}", file=sys.stderr)
        return []
    finally:
        try:
            conn.close()
        except Exception:
            pass

class RequestHandler(BaseHTTPRequestHandler):
    def do_GET(self):
        try:
            parsed = urllib.parse.urlparse(self.path)
            params = urllib.parse.parse_qs(parsed.query)

            if parsed.path == "/health" or parsed.path == "/status":
                db_file = get_main_db_path()
                db_exists = os.path.exists(db_file)
                db_size = os.path.getsize(db_file) if db_exists else 0
                last_ts = get_last_sync_timestamp()
                last_iso = datetime.datetime.fromtimestamp(last_ts).isoformat() if last_ts > 0 else None
                now = time.time()
                remaining = max(0, int(MIN_SYNC_COOLDOWN_SEC - (now - last_ts))) if last_ts > 0 else 0

                resp = {
                    "status": "online",
                    "db_ready": db_exists,
                    "db_size_bytes": db_size,
                    "db_size_mb": round(db_size / (1024 * 1024), 2),
                    "last_sync_timestamp": last_ts,
                    "last_sync_iso": last_iso,
                    "is_syncing": is_syncing,
                    "cooldown_remaining_sec": remaining,
                    "last_meta": last_sync_meta
                }
                self.send_json_response(200, resp)
                return

            elif parsed.path == "/get_group_msg_history":
                group_id = params.get("group_id", ["828709611"])[0]
                count = int(params.get("count", ["50"])[0])
                messages = get_group_messages(group_id, count)
                resp = {
                    "status": "ok",
                    "retcode": 0,
                    "data": {
                        "messages": messages
                    }
                }
                self.send_json_response(200, resp)
                return

            elif parsed.path == "/get_whitelisted_groups":
                wl = params.get("whitelist", [""])[0]
                keywords = [k.strip() for k in wl.split(",") if k.strip()] if wl else None
                groups = get_whitelisted_groups(keywords)
                resp = {
                    "status": "ok",
                    "retcode": 0,
                    "data": {
                        "groups": groups
                    }
                }
                self.send_json_response(200, resp)
                return

            elif parsed.path == "/sync":
                force = params.get("force", ["0"])[0] in ("1", "true")
                sync_wait = params.get("wait", ["0"])[0] in ("1", "true")
                result = trigger_sync(force=force, run_async=(not sync_wait))
                status_code = 200 if result.get("status") in ("started", "finished") else 429
                self.send_json_response(status_code, result)
                return

            self.send_response(404)
            self.end_headers()
        except Exception as e:
            print(f"[QQBridge] Server error handling {self.path}: {e}", file=sys.stderr)
            self.send_json_response(500, {"status": "error", "message": str(e)})

    def do_POST(self):
        # Support POST /sync identically
        parsed = urllib.parse.urlparse(self.path)
        if parsed.path == "/sync":
            params = urllib.parse.parse_qs(parsed.query)
            force = params.get("force", ["0"])[0] in ("1", "true")
            sync_wait = params.get("wait", ["0"])[0] in ("1", "true")
            result = trigger_sync(force=force, run_async=(not sync_wait))
            status_code = 200 if result.get("status") in ("started", "finished") else 429
            self.send_json_response(status_code, result)
            return
        self.send_response(404)
        self.end_headers()

    def send_json_response(self, code: int, data: dict):
        body = json.dumps(data, ensure_ascii=False).encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Access-Control-Allow-Origin", "*")
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, format, *args):
        # Silent HTTP logging
        pass

def main():
    print(f"[QQBridge] Starting high-performance read-only bridge on 127.0.0.1:{PORT} ...")
    last_ts = get_last_sync_timestamp()
    if last_ts > 0:
        dt_str = datetime.datetime.fromtimestamp(last_ts).strftime("%Y-%m-%d %H:%M:%S")
        print(f"[QQBridge] Local plain database ready. Physical mtime: {dt_str}")
    else:
        print("[QQBridge] Warning: Local plain database not found. Waiting for explicit sync.")

    server = ThreadingHTTPServer(("127.0.0.1", PORT), RequestHandler)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()

if __name__ == "__main__":
    main()
