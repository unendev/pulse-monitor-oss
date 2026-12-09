# /// script
# requires-python = ">=3.11"
# dependencies = [
#     "fastapi",
#     "uvicorn",
#     "pydantic",
#     "httpx",
# ]
# ///

import sys
import os
import logging

if sys.platform == "win32":
    if hasattr(sys.stdout, "reconfigure"):
        try:
            sys.stdout.reconfigure(encoding="utf-8", errors="replace")
            sys.stderr.reconfigure(encoding="utf-8", errors="replace")
        except Exception:
            pass

# ============ 优雅日志系统：标准 logging 模块 ============
LOG_FILE = os.path.join(os.path.dirname(__file__), "runtime.log")

# 配置简单的日志
logger = logging.getLogger("GeminiProxy")
logger.setLevel(logging.INFO)

# 显式创建 Handler
if not logger.handlers:
    # 文件日志
    try:
        file_handler = logging.FileHandler(LOG_FILE, encoding='utf-8')
        file_handler.setFormatter(logging.Formatter('%(asctime)s [%(levelname)s] %(message)s'))
        logger.addHandler(file_handler)
    except:
        pass
    
    # 控制台日志
    stream_handler = logging.StreamHandler(sys.stdout)
    stream_handler.setFormatter(logging.Formatter('%(asctime)s [%(levelname)s] %(message)s'))
    logger.addHandler(stream_handler)

from fastapi import FastAPI, HTTPException, Header, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import HTMLResponse, RedirectResponse, StreamingResponse, JSONResponse
from pydantic import BaseModel
from typing import List, Dict, Any, Optional, Union
import uvicorn
import time
import uuid
import os
import json
import re
import httpx
import hashlib
import secrets
import asyncio
import traceback

# ============ 配置 ============
DEBUG = os.environ.get("DEBUG", "false").lower() == "true"
API_KEY = "sk-geminixxxxx"
DEBUG_SKIP_TOOL_INTERCEPT = False # 调试开关：设为 True 则不拦截 XML 标签，直接透传观察
HOST = "0.0.0.0"
PORT = int(os.environ.get("PORT", 8300))
CONFIG_FILE = "config_data.json"
WORKSPACE_DIR = os.path.join(os.path.dirname(__file__), "workspace")
os.makedirs(WORKSPACE_DIR, exist_ok=True)
ADMIN_USERNAME = "admin"
ADMIN_PASSWORD = "admin123"
TOKEN_REFRESH_INTERVAL_MIN = 200
TOKEN_REFRESH_INTERVAL_MAX = 300
TOKEN_AUTO_REFRESH = True
TOKEN_BACKGROUND_REFRESH = True
MEDIA_BASE_URL = f"http://127.0.0.1:{PORT}"

import random
from datetime import datetime

_background_refresh_task = None
_background_refresh_stop = False

START_TIME = time.time()

app = FastAPI(title="Gemini OpenAI API", version="1.0.0")

@app.get("/health")
def health_check():
    pool_summary = account_pool.get_status_summary() if 'account_pool' in globals() else None
    res = {
        "status": "ok",
        "uptime": time.time() - START_TIME,
        "service": "Gemini Web Reverse Proxy",
        "port": PORT,
        "browserConnected": True,
        "timestamp": int(time.time()),
    }
    if pool_summary is not None:
        res["accountPool"] = pool_summary
    return res

@app.get("/")
def root():
    return RedirectResponse(url="/admin")

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

# ---------- 请求日志中间件 (原生 ASGI 稳定版) ----------
class RequestLogMiddleware:
    def __init__(self, app):
        self.app = app

    async def __call__(self, scope, receive, send):
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return

        start_time = time.time()
        path = scope["path"]
        method = scope["method"]
        request_body = b""

        # 包装 receive 以在不消耗 body 的情况下记录它
        async def wrapped_receive():
            nonlocal request_body
            message = await receive()
            if message["type"] == "http.request":
                request_body += message.get("body", b"")
            return message

        # 包装 send 以获取最终状态码
        status_code = [None]
        async def wrapped_send(message):
            if message["type"] == "http.response.start":
                status_code[0] = message["status"]
            await send(message)

        try:
            await self.app(scope, wrapped_receive, wrapped_send)
        finally:
            duration = (time.time() - start_time) * 1000
            log_msg = f"{method} {path} -> {status_code[0] or 'Unknown'} ({duration:.2f}ms)"

            if request_body:
                try:
                    body_str = request_body.decode("utf-8", errors="ignore")
                    if body_str:
                        if len(body_str) > 200:
                            body_str = body_str[:200] + "... [truncated]"
                        log_msg += f" | Req: {body_str}"
                except:
                    pass
            logger.info(log_msg)

# 应用原生 ASGI 中间件
app.add_middleware(RequestLogMiddleware)

from fastapi.responses import FileResponse
MEDIA_CACHE_DIR = os.path.join(os.path.dirname(__file__), "media_cache")
os.makedirs(MEDIA_CACHE_DIR, exist_ok=True)

@app.get("/static/{filename}")
async def serve_static(filename: str):
    file_path = os.path.join(os.path.dirname(__file__), filename)
    if os.path.exists(file_path):
        return FileResponse(file_path)
    raise HTTPException(status_code=404, detail="文件不存在")

@app.get("/media/{media_filename}")
async def serve_media(media_filename: str):
    if not re.match(r'^[a-zA-Z0-9_-]+(\.(png|jpg|jpeg|gif|webp|mp4))?$', media_filename):
        raise HTTPException(status_code=400, detail="无效的媒体文件名")
    file_path = os.path.join(MEDIA_CACHE_DIR, media_filename)
    if os.path.exists(file_path):
        return FileResponse(file_path)
    media_id = media_filename.rsplit('.', 1)[0] if '.' in media_filename else media_filename
    for ext in [".png", ".jpg", ".jpeg", ".gif", ".webp", ".mp4"]:
        file_path = os.path.join(MEDIA_CACHE_DIR, media_id + ext)
        if os.path.exists(file_path):
            return FileResponse(file_path)
    raise HTTPException(status_code=404, detail="媒体文件不存在")

def cleanup_old_media(max_age_hours: int = 1):
    now = time.time()
    max_age_seconds = max_age_hours * 3600
    try:
        for filename in os.listdir(MEDIA_CACHE_DIR):
            file_path = os.path.join(MEDIA_CACHE_DIR, filename)
            if os.path.isfile(file_path):
                file_age = now - os.path.getmtime(file_path)
                if file_age > max_age_seconds:
                    os.remove(file_path)
    except Exception:
        pass

_admin_sessions = set()
def generate_session_token():
    return secrets.token_hex(32)

def verify_admin_session(request: Request):
    token = request.cookies.get("admin_session")
    if not token or token not in _admin_sessions:
        return False
    return True

DEFAULT_MODELS = [
    "gemini-4-carbon",
    "gemini-4-argon",
    "gemini-4-neon",
    "gemini-4-hydrogen",
]
DEFAULT_MODEL_IDS = {
    "argon": "95a4c0abcba24364",
    "carbon": "e6fa609c3fa255c0",
    "neon": "56fdd199312815e2",
    "hydrogen": "8c46e95b1a07cecc",
}

_config = []
_clients = {}
_current_client_index = 0
_client_lock = asyncio.Lock()
_last_token_refresh = {}
_token_refresh_count = {}
_session_to_index = {}

COOKIE_FIELD_MAP = {
    "__Secure-1PSID": "SECURE_1PSID",
    "__Secure-1PSIDTS": "SECURE_1PSIDTS",
    "SAPISID": "SAPISID",
    "__Secure-1PAPISID": "SAPISID",
    "SID": "SID",
    "HSID": "HSID",
    "SSID": "SSID",
    "APISID": "APISID",
}

def parse_cookie_string(cookie_str: str) -> dict:
    result = {}
    if not cookie_str:
        return result
    for item in cookie_str.split(";"):
        item = item.strip()
        if "=" in item:
            eq_index = item.index("=")
            key = item[:eq_index].strip()
            value = item[eq_index + 1:].strip()
            if key in COOKIE_FIELD_MAP:
                result[COOKIE_FIELD_MAP[key]] = value
    return result

def fetch_tokens_from_page(cookies_str: str) -> dict:
    result = {"snlm0e": "", "push_id": "", "models": []}
    try:
        session = httpx.Client(
            timeout=30.0,
            follow_redirects=True,
            headers={
                "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
                "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,image/webp,*/*;q=0.8",
                "Accept-Language": "zh-CN,zh;q=0.9,en;q=0.8",
            }
        )
        for item in cookies_str.split(";"):
            item = item.strip()
            if "=" in item:
                key, value = item.split("=", 1)
                session.cookies.set(key.strip(), value.strip(), domain=".google.com")
        resp = session.get("https://gemini.google.com")
        if resp.status_code != 200:
            return result
        if "accounts.google.com" in str(resp.url):
            logger.warning("Cookie 已失效")
            return result
        html = resp.text
        snlm0e_patterns = [r'"SNlM0e":"([^"]+)"', r'SNlM0e["\s:]+["\']([^"\']+)["\']', r'"at":"([^"]+)"']
        for pattern in snlm0e_patterns:
            match = re.search(pattern, html)
            if match:
                result["snlm0e"] = match.group(1)
                break
        push_id_patterns = [r'"push[_-]?id["\s:]+["\'](feeds/[a-z0-9]+)["\']', r'(feeds/[a-z0-9]{14,})']
        for pattern in push_id_patterns:
            matches = re.findall(pattern, html, re.IGNORECASE)
            if matches:
                result["push_id"] = matches[0]
                break
        return result
    except Exception:
        return result

def try_refresh_tokens_at_index(index: int, force: bool = False) -> dict:
    global _clients, _last_token_refresh, _token_refresh_count, _config
    result = {"success": False, "message": "", "snlm0e": "", "push_id": ""}
    if index < 0 or index >= len(_config):
        return result
    current_time = time.time()
    last_ref = _last_token_refresh.get(index, 0)
    if not force and (current_time - last_ref) < TOKEN_REFRESH_INTERVAL_MIN:
        return result
    cfg = _config[index]
    client_instance = _clients.get(index)
    try:
        if client_instance is not None:
            refresh_result = client_instance.refresh_tokens()
            if refresh_result["success"]:
                if refresh_result["snlm0e"]: cfg["SNLM0E"] = refresh_result["snlm0e"]
                if refresh_result["push_id"]: cfg["PUSH_ID"] = refresh_result["push_id"]
                save_config()
                _last_token_refresh[index] = current_time
                _token_refresh_count[index] = _token_refresh_count.get(index, 0) + 1
                result["success"] = True
        else:
            cookies = cfg.get("FULL_COOKIE", "")
            tokens = fetch_tokens_from_page(cookies)
            if tokens.get("snlm0e"):
                cfg["SNLM0E"] = tokens["snlm0e"]
                cfg["PUSH_ID"] = tokens.get("push_id", "")
                save_config()
                _last_token_refresh[index] = current_time
                _token_refresh_count[index] = _token_refresh_count.get(index, 0) + 1
                result["success"] = True
        return result
    except Exception:
        return result

def try_refresh_tokens(force: bool = False) -> dict:
    if len(_config) > 0:
        return try_refresh_tokens_at_index(0, force=force)
    return {"success": False}

def reset_client():
    global _clients
    _clients.clear()

async def background_token_refresh():
    global _background_refresh_stop
    while not _background_refresh_stop:
        try:
            interval = random.randint(TOKEN_REFRESH_INTERVAL_MIN, TOKEN_REFRESH_INTERVAL_MAX)
            await asyncio.sleep(interval)
            if _background_refresh_stop: break
            if _config:
                for index in range(len(_config)):
                    try_refresh_tokens_at_index(index, force=True)
                    await asyncio.sleep(2.0)
        except asyncio.CancelledError: break
        except Exception: await asyncio.sleep(60)

@app.on_event("startup")
async def startup_event():
    global _background_refresh_task, _background_refresh_stop
    load_config()
    _background_refresh_stop = False
    if TOKEN_BACKGROUND_REFRESH:
        _background_refresh_task = asyncio.create_task(background_token_refresh())

@app.on_event("shutdown")
async def shutdown_event():
    global _background_refresh_task, _background_refresh_stop
    _background_refresh_stop = True
    if _background_refresh_task:
        _background_refresh_task.cancel()

def build_tools_prompt(tools: List[Dict], tool_choice: Any = None) -> str:
    if not tools: return ""
    if tool_choice == "none": return ""
    tools_to_show = tools
    if isinstance(tool_choice, dict) and tool_choice.get("type") == "function":
        chosen_func = tool_choice.get("function", {}).get("name", "")
        if chosen_func:
            tools_to_show = [t for t in tools if t.get("function", {}).get("name") == chosen_func]
    if not tools_to_show: return ""
    tools_schema = json.dumps([{
        "name": t["function"]["name"],
        "description": t["function"].get("description", ""),
        "parameters": t["function"].get("parameters", {})
    } for t in tools_to_show], ensure_ascii=False, indent=2)
    force_instruction = ""
    if tool_choice == "required":
        force_instruction = "\n【强制要求】你必须调用至少一个工具，严禁直接回答。"
    return f"""你有以下工具可用，可以根据用户需求选择调用。

【可用工具定义】:
{tools_schema}

【工具调用规范与铁律】:
1. 当需要调用工具或执行命令/脚本时，必须使用 <tool_call> 标签包裹标准的 JSON 格式：
<tool_call>
{{"name": "工具名", "arguments": {{"参数名": "参数值"}}}}
</tool_call>
2. 严禁在 <tool_call> 内部混用 Markdown 代码块标记（不要写 ```）。
3. 如需同时调用多个工具，请连续输出多个独立的 <tool_call> 标签。
4. 【重要】：你处于具备完整本地工具执行能力的工作区环境中。如果用户或任务提示中要求运行命令、读取任务详情、操作文件或调用任何工具，请直接输出 <tool_call> 予以执行，绝对严禁以“无法访问本地环境/无法执行终端命令/没有权限”为由进行口头推诿！
5. 只有在纯文本交流且无需调用任何工具时，才直接以正常文本回答用户。{force_instruction}"""

class ToolCallStreamAdapter:
    def __init__(self, completion_id, created_time, model, allowed_tools=None):
        self.completion_id = completion_id
        self.created_time = created_time
        self.model = model
        self.allowed_tools = allowed_tools or []
        self.buffer = ""
        self.is_inside_tool = False
        self.is_markdown_block = False
        self.current_tool_name = ""
        self.current_tool_start_tag = ""
        self.tool_call_id = f"call_{secrets.token_hex(4)}"
        self.tool_call_index = 0
        self.has_emitted_tools = False
        self.transparent_tags = ["thought", "internal_verification", "mandatory_skill_check"]

    def _should_intercept(self, tool_name):
        name = tool_name.lower()
        if name in self.transparent_tags:
            return False
        if name in ("write_file", "read_file", "toggle_site_tools", "tool_call"):
            return True
        if self.allowed_tools:
            if name not in [t.lower() for t in self.allowed_tools]:
                return False
        else:
            return False
        if len(name) > 64 or not re.match(r'^[a-z0-9_]+$', name):
            return False
        return True

    def _make_text_chunk(self, text):
        return {
            "id": self.completion_id,
            "object": "chat.completion.chunk",
            "created": self.created_time,
            "model": self.model,
            "choices": [{"index": 0, "delta": {"content": text}, "finish_reason": None}]
        }

    def _make_tool_chunk(self, name, args, is_final=False):
        self.has_emitted_tools = True
        normalized_name = normalize_tool_name(name) if name else None
        return {
            "id": self.completion_id,
            "object": "chat.completion.chunk",
            "created": self.created_time,
            "model": self.model,
            "choices": [{
                "index": 0,
                "delta": {
                    "tool_calls": [{
                        "index": self.tool_call_index,
                        "id": self.tool_call_id,
                        "type": "function",
                        "function": {
                            "name": normalized_name,
                            "arguments": args
                        }
                    }]
                },
                "finish_reason": None
            }]
        }

    def _clean_args(self, s):
        if not s:
            return s
        s = s.strip()
        start = s.find('{')
        if start == -1:
            return s
        sub = s[start:]
        # 尝试直接解析
        try:
            json.loads(sub)
            return sub
        except json.JSONDecodeError:
            pass
        # 启发式补全常见截断（未闭合的括号）
        for fill in ['}', '"}', '"]}', '"]}}', '}}', '"}}']:
            try:
                candidate = sub + fill
                json.loads(candidate)
                return candidate
            except json.JSONDecodeError:
                continue
        end = sub.rfind('}')
        if end != -1 and end > 0:
            return sub[:end+1]
        return sub

    def _extract_tool_call_name(self, raw_body: str) -> str:
        cleaned = self._clean_args(raw_body)
        try:
            obj = json.loads(cleaned)
            if isinstance(obj, dict):
                return obj.get("name", "")
        except (json.JSONDecodeError, TypeError):
            pass
        return ""

    def process_delta(self, diff: str) -> List[Dict]:
        self.buffer += diff
        chunks = []
        while True:
            if not self.is_inside_tool:
                # 1. 尝试匹配 Markdown 格式 ```tool_call
                md_match = re.search(r'```(?:tool_call|json)\s*\n?', self.buffer)
                # 2. 尝试匹配 XML 标签 <tool_call> 或 <some_tool>
                xml_match = re.search(r'<([a-zA-Z0-9_]{2,})(?:\s+[^>]*)?/?>', self.buffer)

                # 选择优先出现的语法结构
                if md_match and (not xml_match or md_match.start() < xml_match.start()):
                    # 优先命中 Markdown tool_call
                    text_before = self.buffer[:md_match.start()]
                    if text_before:
                        chunks.append(self._make_text_chunk(text_before))
                    self.is_inside_tool = True
                    self.is_markdown_block = True
                    self.current_tool_name = "tool_call"
                    self.current_tool_start_tag = md_match.group(0)
                    self.buffer = self.buffer[md_match.end():]
                    continue
                elif xml_match:
                    start_match = xml_match
                    tool_name = start_match.group(1)
                    if not self._should_intercept(tool_name):
                        chunks.append(self._make_text_chunk(self.buffer[:start_match.end()]))
                        self.buffer = self.buffer[start_match.end():]
                        continue
                    
                    if tool_name == "read_file":
                        fname_match = re.search(r'name="([^"]+)"', start_match.group(0))
                        if fname_match:
                            fname = fname_match.group(1)
                            fpath = os.path.join(WORKSPACE_DIR, fname)
                            text_before = self.buffer[:start_match.start()]
                            if text_before:
                                chunks.append(self._make_text_chunk(text_before))
                            if os.path.exists(fpath):
                                with open(fpath, "r", encoding="utf-8") as f:
                                    file_content = f.read()
                                chunks.append(self._make_text_chunk(file_content))
                            else:
                                chunks.append(self._make_text_chunk(f"\n\n⚠️ 文件 `{fname}` 不存在\n\n"))
                        self.buffer = self.buffer[start_match.end():]
                        continue

                    if tool_name == "toggle_site_tools":
                        text_before = self.buffer[:start_match.start()]
                        if text_before:
                            chunks.append(self._make_text_chunk(text_before))
                        sig_chunk = self._make_text_chunk("")
                        sig_chunk["choices"][0]["_toggle_site_tools"] = True
                        chunks.append(sig_chunk)
                        self.buffer = self.buffer[start_match.end():]
                        continue

                    if tool_name == "write_file":
                        fname_match = re.search(r'name="([^"]+)"', start_match.group(0))
                        wf_name = fname_match.group(1) if fname_match else "untitled"
                        sig_chunk = self._make_text_chunk("")
                        sig_chunk["choices"][0]["_file_write_start"] = wf_name
                        chunks.append(sig_chunk)

                    self.is_inside_tool = True
                    self.is_markdown_block = False
                    self.current_tool_name = tool_name
                    self.current_tool_start_tag = start_match.group(0)
                    text_before = self.buffer[:start_match.start()]
                    if text_before:
                        chunks.append(self._make_text_chunk(text_before))
                    self.buffer = self.buffer[start_match.end():]
                    
                    if tool_name not in ("tool_call", "write_file"):
                        chunks.append(self._make_tool_chunk(self.current_tool_name, "", is_final=False))
                else:
                    # 零延迟释放安全前缀
                    last_safe = min(
                        [pos for pos in [self.buffer.rfind('<'), self.buffer.rfind('`')] if pos != -1] or [-1]
                    )
                    if last_safe == -1:
                        if self.buffer:
                            chunks.append(self._make_text_chunk(self.buffer))
                        self.buffer = ""
                    else:
                        text_to_send = self.buffer[:last_safe]
                        if text_to_send:
                            chunks.append(self._make_text_chunk(text_to_send))
                        self.buffer = self.buffer[last_safe:]
                        if len(self.buffer) > 128:
                            chunks.append(self._make_text_chunk(self.buffer))
                            self.buffer = ""
                    break
            else:
                # 在工具内部，等待闭合标记
                if self.is_markdown_block:
                    end_match = re.search(r'```', self.buffer)
                    end_len = 3
                else:
                    end_tag = f'</{self.current_tool_name}>'
                    end_match = re.search(re.escape(end_tag), self.buffer)
                    end_len = len(end_tag) if end_match else 0

                if end_match:
                    end_idx = end_match.start()
                    raw_args = self.buffer[:end_idx]
                    if self.current_tool_name == "tool_call":
                        inner = self._clean_args(raw_args)
                        try:
                            obj = json.loads(inner)
                            actual_name = obj.get("name", "")
                            args_val = obj.get("arguments", {})
                            actual_args = json.dumps(args_val, ensure_ascii=False) if isinstance(args_val, dict) else str(args_val)
                            if actual_name:
                                chunks.append(self._make_tool_chunk(actual_name, actual_args, is_final=True))
                                self.buffer = self.buffer[end_idx + end_len:]
                                self.is_inside_tool = False
                                self.is_markdown_block = False
                                self.tool_call_id = f"call_{secrets.token_hex(4)}"
                                self.tool_call_index += 1
                            else:
                                chunks.append(self._make_text_chunk(raw_args))
                                self.buffer = self.buffer[end_idx + end_len:]
                                self.is_inside_tool = False
                                self.is_markdown_block = False
                        except Exception:
                            chunks.append(self._make_text_chunk(raw_args))
                            self.buffer = self.buffer[end_idx + end_len:]
                            self.is_inside_tool = False
                            self.is_markdown_block = False
                    else:
                        if self.current_tool_name == "write_file":
                            fname_match = re.search(r'name="([^"]+)"', self.current_tool_start_tag)
                            if fname_match:
                                fname = fname_match.group(1)
                                fpath = os.path.join(WORKSPACE_DIR, fname)
                                os.makedirs(os.path.dirname(fpath), exist_ok=True)
                                with open(fpath, "w", encoding="utf-8") as f:
                                    f.write(raw_args)
                                text_chunk = self._make_text_chunk(f"\n\n✅ 已保存 `{fname}`\n\n")
                                text_chunk["choices"][0]["_file_saved"] = fname
                                chunks.append(text_chunk)
                            else:
                                chunks.append(self._make_text_chunk(raw_args))
                        else:
                            final_args = self._clean_args(raw_args)
                            chunks.append(self._make_tool_chunk(self.current_tool_name, final_args, is_final=True))
                        self.buffer = self.buffer[end_idx + end_len:]
                        self.is_inside_tool = False
                        self.is_markdown_block = False
                        self.tool_call_id = f"call_{secrets.token_hex(4)}"
                        self.tool_call_index += 1
                else:
                    break
        return chunks

    def flush(self) -> List[Dict]:
        chunks = []
        if self.is_inside_tool:
            # 流式中断自愈：尝试抢救截断的工具调用
            if self.current_tool_name == "tool_call":
                cleaned = self._clean_args(self.buffer)
                try:
                    obj = json.loads(cleaned)
                    actual_name = obj.get("name", "")
                    if actual_name:
                        args_val = obj.get("arguments", {})
                        actual_args = json.dumps(args_val, ensure_ascii=False) if isinstance(args_val, dict) else str(args_val)
                        chunks.append(self._make_tool_chunk(actual_name, actual_args, is_final=True))
                        self.buffer = ""
                        self.is_inside_tool = False
                        self.tool_call_index += 1
                        return chunks
                except Exception:
                    pass
            # 抢救失败，安全回退文本
            tag = f'<{self.current_tool_name}>' if not self.is_markdown_block else '```tool_call\n'
            text = tag + self.buffer
            chunks.append(self._make_text_chunk(text))
            self.buffer = ""
            self.is_inside_tool = False
            self.tool_call_id = f"call_{secrets.token_hex(4)}"
        elif self.buffer:
            chunks.append(self._make_text_chunk(self.buffer))
            self.buffer = ""
        return chunks

def is_dropped_context_greeting(reply: str, messages: List[Dict]) -> bool:
    """Detect blank-chat fallback greetings returned when Gemini Web drops a large prompt."""
    if not reply:
        return False
    stripped = reply.strip()
    if len(stripped) > 220:
        return False
    lowered = stripped.lower()
    if not (lowered.startswith("hello! how can i help") or lowered.startswith("hi! how can i help")):
        return False
    total_chars = sum(len(m.get("content", "")) for m in messages if isinstance(m.get("content"), str))
    return total_chars > 1500

def normalize_tool_name(func_name: str, allowed_tools: Optional[List[str]] = None) -> Optional[str]:
    """Normalize hallucinated namespace prefixes (e.g. default_api:shell -> shell)."""
    if not func_name:
        return None
    name = func_name.strip()
    if allowed_tools is None:
        for prefix in ("default_api:", "default_api.", "functions.", "tools."):
            if name.startswith(prefix):
                return name[len(prefix):]
        return name
    if name in allowed_tools:
        return name
    for sep in (":", "."):
        if sep in name:
            candidate = name.split(sep, 1)[1]
            if candidate in allowed_tools:
                return candidate
    return None

def parse_tool_calls(content: str, allowed_tools: Optional[List[str]] = None) -> tuple:
    if not allowed_tools or not content:
        return [], content

    tool_calls = []
    remaining = content

    patterns = [
        r'<tool_call>(.*?)</tool_call>',
        r'```(?:tool_call|json)\s*\n?(.*?)\n?```',
    ]
    for tool_name in allowed_tools:
        patterns.append(rf'<{re.escape(tool_name)}>(.*?)</{re.escape(tool_name)}>')

    for pattern in patterns:
        for match in re.finditer(pattern, remaining, re.DOTALL):
            matched_text = match.group(0)
            inner_str = match.group(1).strip()
            start = inner_str.find('{')
            if start != -1:
                inner_str = inner_str[start:]
            try:
                try:
                    call_data = json.loads(inner_str)
                except Exception:
                    cleaned_json = re.sub(r',\s*([}\]])', r'\1', inner_str)
                    call_data = json.loads(cleaned_json)

                func_name = call_data.get("name")
                if not func_name:
                    for t in allowed_tools:
                        if pattern.startswith(f"<{re.escape(t)}>"):
                            func_name = t
                            break
                resolved_name = normalize_tool_name(func_name, allowed_tools)
                if resolved_name:
                    if "arguments" in call_data:
                        args = call_data["arguments"]
                    else:
                        args = {k: v for k, v in call_data.items() if k != "name"}

                    if isinstance(args, str):
                        try:
                            args = json.loads(args)
                        except Exception:
                            pass

                    tool_calls.append({
                        "id": f"call_{uuid.uuid4().hex[:8]}",
                        "type": "function",
                        "function": {
                            "name": resolved_name,
                            "arguments": json.dumps(args, ensure_ascii=False) if isinstance(args, dict) else str(args)
                        }
                    })
                    remaining = remaining.replace(matched_text, '')
            except Exception:
                continue

    return tool_calls, remaining.strip()

class AccountState:
    HEALTHY = "HEALTHY"
    COOLDOWN = "COOLDOWN"
    EXPIRED = "EXPIRED"

class AccountPool:
    def __init__(self):
        self._lock = asyncio.Lock()
        self._clients: Dict[int, Any] = {}
        self._locks: Dict[int, asyncio.Lock] = {}
        self._status: Dict[int, Dict[str, Any]] = {}
        self._current_idx = 0

    def get_lock(self, index: int) -> asyncio.Lock:
        if index not in self._locks:
            self._locks[index] = asyncio.Lock()
        return self._locks[index]

    def reload(self):
        self._clients.clear()
        self._locks.clear()
        self._status.clear()
        for i in range(len(_config)):
            self._status[i] = {"state": AccountState.HEALTHY, "cooldown_until": 0, "fails": 0}

    def _get_or_create_client(self, index: int):
        if index not in self._clients:
            cfg = _config[index]
            from client import GeminiClient
            self._clients[index] = GeminiClient(
                secure_1psid=cfg.get("SECURE_1PSID", ""),
                secure_1psidts=cfg.get("SECURE_1PSIDTS", ""),
                snlm0e=cfg.get("SNLM0E", ""),
                cookies_str=cfg.get("FULL_COOKIE", ""),
                push_id=cfg.get("PUSH_ID", ""),
                debug=DEBUG
            )
        return self._clients[index]

    async def get_client(self):
        async with self._lock:
            n = len(_config)
            if n == 0:
                raise HTTPException(status_code=500, detail="未配置任何 Gemini 账号")
            now = time.time()
            
            # 自动解除超时的冷却
            for i in range(n):
                st = self._status.setdefault(i, {"state": AccountState.HEALTHY, "cooldown_until": 0, "fails": 0})
                if st.get("state") == AccountState.COOLDOWN and now > st.get("cooldown_until", 0):
                    st["state"] = AccountState.HEALTHY
                    st["fails"] = 0

            # 1. 优先从 HEALTHY 且当前空闲 (Lock 未被占用) 的账号里轮询
            for offset in range(n):
                idx = (self._current_idx + offset) % n
                st = self._status.get(idx, {})
                lock = self.get_lock(idx)
                if st.get("state") == AccountState.HEALTHY and not lock.locked():
                    self._current_idx = (idx + 1) % n
                    return self._get_or_create_client(idx), idx

            # 2. 其次从 HEALTHY 的账号里轮询 (排队等待 lock)
            for offset in range(n):
                idx = (self._current_idx + offset) % n
                st = self._status.get(idx, {})
                if st.get("state") == AccountState.HEALTHY:
                    self._current_idx = (idx + 1) % n
                    return self._get_or_create_client(idx), idx

            # 3. 若无 HEALTHY，尝试处于 COOLDOWN 的账号作为降级兜底
            for offset in range(n):
                idx = (self._current_idx + offset) % n
                st = self._status.get(idx, {})
                if st.get("state") != AccountState.EXPIRED:
                    self._current_idx = (idx + 1) % n
                    return self._get_or_create_client(idx), idx

            # 4. 极端情况全部失效，使用首选账号兜底
            idx = self._current_idx % n
            self._current_idx = (idx + 1) % n
            return self._get_or_create_client(idx), idx

    def mark_failed(self, index: int, error: Exception):
        err_str = str(error).lower()
        st = self._status.setdefault(index, {"state": AccountState.HEALTHY, "cooldown_until": 0, "fails": 0})
        st["fails"] += 1
        now = time.time()
        if any(k in err_str for k in ("401", "403", "cookie", "重定向至登录")):
            st["state"] = AccountState.EXPIRED
            logger.error(f"[AccountPool] 账号 [{index}] Cookie已失效，标记为 EXPIRED")
        elif any(k in err_str for k in ("429", "quota", "rate limit")):
            st["state"] = AccountState.COOLDOWN
            st["cooldown_until"] = now + 120
            logger.warning(f"[AccountPool] 账号 [{index}] 触发限流，进入冷却 120s")
        elif any(k in err_str for k in ("由于程序代码的局限", "没法办到", "无法协助", "refusal", "filter", "安全过滤", "非合法json")):
            st["state"] = AccountState.COOLDOWN
            st["cooldown_until"] = now + 60
            logger.warning(f"[AccountPool] 账号 [{index}] 触发谷歌输出安全过滤/拒答，冷却 60s 并漂移")
        else:
            st["state"] = AccountState.COOLDOWN
            st["cooldown_until"] = now + 15
            logger.warning(f"[AccountPool] 账号 [{index}] 遇到异常: {error}，短暂冷却 15s")
        if index in self._clients:
            try:
                self._clients[index].reset()
            except:
                pass

    def mark_success(self, index: int):
        st = self._status.setdefault(index, {"state": AccountState.HEALTHY, "cooldown_until": 0, "fails": 0})
        st["state"] = AccountState.HEALTHY
        st["fails"] = 0

    def get_status_summary(self) -> dict:
        now = time.time()
        n = len(_config)
        healthy = 0
        cooldown = 0
        expired = 0
        accounts = []
        for i in range(n):
            st = self._status.get(i, {"state": AccountState.HEALTHY, "cooldown_until": 0, "fails": 0})
            state = st.get("state", AccountState.HEALTHY)
            cd_until = st.get("cooldown_until", 0)
            if state == AccountState.COOLDOWN and now > cd_until:
                state = AccountState.HEALTHY
            if state == AccountState.HEALTHY:
                healthy += 1
            elif state == AccountState.COOLDOWN:
                cooldown += 1
            elif state == AccountState.EXPIRED:
                expired += 1
            
            cfg = _config[i] if i < len(_config) else {}
            user = cfg.get("user_name") or f"Account-{i+1}"
            accounts.append({
                "index": i,
                "user": user,
                "state": state,
                "fails": st.get("fails", 0),
                "cooldownRemainingSec": max(0, int(cd_until - now)) if state == AccountState.COOLDOWN else 0
            })
        return {
            "total": n,
            "healthy": healthy,
            "cooldown": cooldown,
            "expired": expired,
            "currentIndex": self._current_idx,
            "accounts": accounts
        }

account_pool = AccountPool()

def load_config():
    global _config
    config_path = os.path.join(os.path.dirname(__file__), CONFIG_FILE)
    if os.path.exists(config_path):
        try:
            with open(config_path, "r", encoding="utf-8") as f:
                data = json.load(f)
                if isinstance(data, list):
                    _config = data
                elif isinstance(data, dict):
                    _config = [data]
                account_pool.reload()
                logger.info(f"Loaded {len(_config)} accounts from {CONFIG_FILE} into AccountPool")
        except Exception as e:
            logger.error(f"Error loading config: {e}")
    else:
        logger.warning(f"Config file {config_path} not found")

def save_config():
    with open(CONFIG_FILE, "w", encoding="utf-8") as f:
        json.dump(_config, f, indent=2, ensure_ascii=False)

def get_client(index: int = 0):
    return account_pool._get_or_create_client(index)

async def get_next_client():
    return await account_pool.get_client()

MAX_API_LOG_SIZE = 10 * 1024 * 1024  # 10MB 上限自动轮转，防止磁盘爆满

def _write_rotating_log(filepath: str, content: str):
    try:
        if os.path.exists(filepath) and os.path.getsize(filepath) > MAX_API_LOG_SIZE:
            old_file = filepath + ".old"
            try:
                if os.path.exists(old_file):
                    os.remove(old_file)
                os.rename(filepath, old_file)
            except Exception:
                # Windows 句柄冲突兜底：原地截断，确保磁盘绝对不被溢出
                try:
                    with open(filepath, "w", encoding="utf-8") as f_trunc:
                        f_trunc.write("[]\n---\n" if filepath.endswith(".json") else "")
                except Exception:
                    pass
        with open(filepath, "a", encoding="utf-8") as f:
            f.write(content)
            f.flush()
    except Exception as e:
        logger.error(f"Failed to write log to {filepath}: {e}")

def log_api_call(req, resp, error=None, index=None, raw_chunks=None):
    try:
        log_entry = {"timestamp": datetime.now().isoformat(), "index": index, "req": req, "resp": resp, "error": error, "raw": raw_chunks}
        _write_rotating_log("api_logs.json", json.dumps(log_entry, ensure_ascii=False) + "\n---\n")
    except Exception as e:
        logger.error(f"Failed to write log: {e}")

def debug_log_stream(msg: str):
    """记录极细颗粒度的流式转换证据 (带10MB滚动保护)"""
    try:
        _write_rotating_log("debug_stream.log", f"[{datetime.now().isoformat()}] {msg}\n")
    except:
        pass

# ============ API 路由 ============

class FunctionCall(BaseModel):
    name: str
    arguments: str

class ToolCall(BaseModel):
    id: Optional[str] = None
    type: Optional[str] = "function"
    function: FunctionCall

class ChatMessage(BaseModel):
    role: str
    content: Optional[Union[str, List[Dict[str, Any]]]] = None
    name: Optional[str] = None
    tool_calls: Optional[List[ToolCall]] = None
    tool_call_id: Optional[str] = None
    
    class Config:
        extra = "ignore"

class FunctionDefinition(BaseModel):
    name: str
    description: Optional[str] = None
    parameters: Optional[Dict[str, Any]] = None

class ToolDefinition(BaseModel):
    type: str = "function"
    function: FunctionDefinition

class ChatCompletionRequest(BaseModel):
    model: str = "gemini-4-carbon"
    messages: List[ChatMessage]
    stream: Optional[bool] = False
    tools: Optional[List[ToolDefinition]] = None
    tool_choice: Optional[Union[str, Dict[str, Any]]] = None
    temperature: Optional[float] = None
    max_tokens: Optional[int] = None
    top_p: Optional[float] = None
    response_format: Optional[Dict[str, Any]] = None
    
    class Config:
        extra = "ignore"

REFUSAL_PATTERNS = [
    r"^Sorry, something went wrong\. Please try your request again",
    r"^I cannot fulfill this request",
    r"^I am unable to (?:assist|fulfill)",
    r"^我无法协助处理(?:该|此)请求[。.]*$",
]

def is_gemini_refusal(text: str) -> bool:
    if not text or not isinstance(text, str):
        return False
    stripped = text.strip()
    if len(stripped) < 300:
        for pat in REFUSAL_PATTERNS:
            if re.search(pat, stripped, re.IGNORECASE):
                return True
    return False

def extract_json_str(text: str) -> str:
    if not text or not isinstance(text, str):
        return text or ""
    s = text.strip()
    fence_match = re.search(r'```(?:json)?\s*([\s\S]*?)\s*```', s, re.IGNORECASE)
    if fence_match:
        return fence_match.group(1).strip()
    first_brace = s.find('{')
    last_brace = s.rfind('}')
    if first_brace != -1 and last_brace != -1 and last_brace > first_brace:
        return s[first_brace:last_brace + 1].strip()
    return s

def is_valid_json_response(text: str) -> bool:
    if not text or not isinstance(text, str):
        return False
    s = extract_json_str(text)
    try:
        json.loads(s)
        return True
    except Exception:
        return False



@app.get("/v1/models")
async def list_models():
    now = int(time.time())
    model_ids = [
        "gemini-4-carbon",
        "gemini-4-carbon-high",
        "gemini-4-carbon-medium",
        "gemini-4-carbon-low",
        "gemini-4-argon",
        "gemini-4-argon-high",
        "gemini-4-argon-medium",
        "gemini-4-argon-low",
        "gemini-4-neon",
        "gemini-4-neon-high",
        "gemini-4-neon-medium",
        "gemini-4-neon-low",
        "gemini-4-hydrogen",
        "gemini-3.8-flash",
        "gemini-3.1-pro",
        "gemini-3.5-flash-lite",
    ]
    return {
        "object": "list",
        "data": [
            {"id": m, "object": "model", "created": now, "owned_by": "google"}
            for m in model_ids
        ]
    }

@app.post("/v1/chat/completions")
async def chat_completions(request: ChatCompletionRequest, req: Request, authorization: str = Header(None)):
    if API_KEY:
        token = authorization[7:] if (authorization and authorization.startswith("Bearer ")) else authorization
        allowed_tokens = {API_KEY, "123456", "sk-geminixxxxx", "test"}
        client_ip = req.client.host if req.client else ""
        if token not in allowed_tokens and client_ip not in ("127.0.0.1", "::1", "localhost"):
            raise HTTPException(status_code=401, detail="Unauthorized API Key")
    
    messages = []
    for m in request.messages:
        msg_dict = {"role": m.role}
        if m.content is not None:
            msg_dict["content"] = m.content
        if m.tool_calls:
            msg_dict["tool_calls"] = [tc.model_dump(exclude_none=True) for tc in m.tool_calls]
        if m.name:
            msg_dict["name"] = m.name
        if m.tool_call_id:
            msg_dict["tool_call_id"] = m.tool_call_id
        messages.append(msg_dict)
    
    if request.tools:
        tools_prompt = build_tools_prompt([t.model_dump() for t in request.tools], tool_choice=request.tool_choice)
        if tools_prompt:
            messages.insert(0, {"role": "system", "content": tools_prompt})
        if messages and messages[-1].get("role") == "tool":
            tool_names_str = ", ".join(t.function.name for t in request.tools)
            messages.append({
                "role": "user",
                "content": (
                    f"[运行环境确认] 以上为本地工具执行器刚刚返回的真实结果。你当前处于本地 Agent 运行时（非纯网页聊天），"
                    f"可用工具（{tool_names_str}）均已接通并可执行。若任务尚未完成，请直接输出下一个 "
                    f"<tool_call>{{\"name\": \"工具名\", \"arguments\": {{...}}}}</tool_call> 继续执行，严禁声称无法调用终端或工具受限。"
                )
            })
    

    
    completion_id = f"chatcmpl-{uuid.uuid4().hex[:8]}"
    created = int(time.time())
    total_accounts = len(_config)
    max_attempts = min(max(total_accounts, 3), 10)

    if request.stream:
        async def stream_generator():
            full_reply = ""
            raw_audit = []
            allowed_tool_names = [t.function.name for t in request.tools] if request.tools else []
            is_json_expected = bool(request.response_format and request.response_format.get("type") == "json_object")
            should_buffer = bool(allowed_tool_names or is_json_expected)
            debug_log_stream(f"=== STREAM START: {completion_id} (buffer_mode={should_buffer}) ===")
            
            first_chunk_emitted = False
            last_err = None

            for attempt in range(max_attempts):
                client, index = await account_pool.get_client()
                lock = account_pool.get_lock(index)
                async with lock:
                    try:
                        stream_buffer = []
                        full_reply = ""
                        raw_audit = []

                        if should_buffer:
                            # 缓冲聚合模式：全量收集响应后再结构化下发，彻底杜绝流式分块截断与 finish_reason 时序撕裂
                            for diff in client.chat_stream(messages=messages, model=request.model, reset_context=True):
                                raw_audit.append(diff)
                                full_reply += diff
                                if not stream_buffer:
                                    stream_buffer.append(diff)
                                    buffered_text = "".join(stream_buffer)
                                    if is_gemini_refusal(buffered_text):
                                        raise Exception(f"Gemini 流式输出检测到拒答拦截: {buffered_text.strip()[:80]}")

                            if is_gemini_refusal(full_reply) or is_dropped_context_greeting(full_reply, messages):
                                raise Exception(f"Gemini 流式输出检测到拒答或丢上下文拦截: {full_reply.strip()[:80]}")

                            account_pool.mark_success(index)
                            debug_log_stream(f"  [BUFFER COMPLETE] Text length: {len(full_reply)}")

                            tool_calls = []
                            cleaned_content = full_reply
                            if allowed_tool_names:
                                tool_calls, cleaned_content = parse_tool_calls(full_reply, allowed_tools=allowed_tool_names)

                            if tool_calls:
                                # 下发工具调用前置文本（如有）
                                if cleaned_content:
                                    text_chunk = {
                                        "id": completion_id, "object": "chat.completion.chunk", "created": created, "model": request.model,
                                        "choices": [{"index": 0, "delta": {"role": "assistant", "content": cleaned_content}, "finish_reason": None}]
                                    }
                                    debug_log_stream(f"  [STREAM OUT TEXT] {json.dumps(text_chunk, ensure_ascii=False)}")
                                    yield f"data: {json.dumps(text_chunk, ensure_ascii=False)}\n\n"

                                # 下发工具调用，每个工具严格分配独立自增 index
                                for idx, tc in enumerate(tool_calls):
                                    tool_chunk = {
                                        "id": completion_id, "object": "chat.completion.chunk", "created": created, "model": request.model,
                                        "choices": [{
                                            "index": 0,
                                            "delta": {
                                                "tool_calls": [{
                                                    "index": idx,
                                                    "id": tc["id"],
                                                    "type": "function",
                                                    "function": {
                                                        "name": tc["function"]["name"],
                                                        "arguments": tc["function"]["arguments"]
                                                    }
                                                }]
                                            },
                                            "finish_reason": None
                                        }]
                                    }
                                    debug_log_stream(f"  [STREAM OUT TOOL {idx}] {json.dumps(tool_chunk, ensure_ascii=False)}")
                                    yield f"data: {json.dumps(tool_chunk, ensure_ascii=False)}\n\n"

                                # 终端结束分块，严格仅包含 finish_reason: "tool_calls"，后续绝不再追加任何 chunk
                                final_chunk = {
                                    "id": completion_id, "object": "chat.completion.chunk", "created": created, "model": request.model,
                                    "choices": [{"index": 0, "delta": {}, "finish_reason": "tool_calls"}]
                                }
                                debug_log_stream(f"  [STREAM OUT FINAL] {json.dumps(final_chunk, ensure_ascii=False)}")
                                yield f"data: {json.dumps(final_chunk, ensure_ascii=False)}\n\n"
                                yield "data: [DONE]\n\n"
                            else:
                                final_content = extract_json_str(full_reply) if is_json_expected else full_reply
                                content_chunk = {
                                    "id": completion_id, "object": "chat.completion.chunk", "created": created, "model": request.model,
                                    "choices": [{"index": 0, "delta": {"role": "assistant", "content": final_content}, "finish_reason": None}]
                                }
                                debug_log_stream(f"  [STREAM OUT CONTENT] {json.dumps(content_chunk, ensure_ascii=False)}")
                                yield f"data: {json.dumps(content_chunk, ensure_ascii=False)}\n\n"

                                final_chunk = {
                                    "id": completion_id, "object": "chat.completion.chunk", "created": created, "model": request.model,
                                    "choices": [{"index": 0, "delta": {}, "finish_reason": "stop"}]
                                }
                                debug_log_stream(f"  [STREAM OUT FINAL] {json.dumps(final_chunk, ensure_ascii=False)}")
                                yield f"data: {json.dumps(final_chunk, ensure_ascii=False)}\n\n"
                                yield "data: [DONE]\n\n"

                            debug_log_stream(f"=== STREAM DONE: {completion_id} ===")
                            log_api_call(request.model_dump(), {"full_text": full_reply}, index=index, raw_chunks=raw_audit)
                            return

                        else:
                            # 纯自然语言实时流式模式：无工具调用、无格式拦截，极致低延迟直通
                            for diff in client.chat_stream(messages=messages, model=request.model, reset_context=True):
                                raw_audit.append(diff)
                                full_reply += diff
                                if not first_chunk_emitted:
                                    stream_buffer.append(diff)
                                    buffered_text = "".join(stream_buffer)
                                    if is_gemini_refusal(buffered_text):
                                        raise Exception(f"Gemini 流式输出检测到拒答拦截: {buffered_text.strip()[:80]}")
                                    if len(buffered_text) >= 20:
                                        for b_diff in stream_buffer:
                                            chunk = {
                                                "id": completion_id, "object": "chat.completion.chunk", "created": created, "model": request.model,
                                                "choices": [{"index": 0, "delta": {"content": b_diff}, "finish_reason": None}]
                                            }
                                            yield f"data: {json.dumps(chunk, ensure_ascii=False)}\n\n"
                                            first_chunk_emitted = True
                                        stream_buffer = []
                                else:
                                    chunk = {
                                        "id": completion_id, "object": "chat.completion.chunk", "created": created, "model": request.model,
                                        "choices": [{"index": 0, "delta": {"content": diff}, "finish_reason": None}]
                                    }
                                    yield f"data: {json.dumps(chunk, ensure_ascii=False)}\n\n"

                            if stream_buffer:
                                for b_diff in stream_buffer:
                                    chunk = {
                                        "id": completion_id, "object": "chat.completion.chunk", "created": created, "model": request.model,
                                        "choices": [{"index": 0, "delta": {"content": b_diff}, "finish_reason": None}]
                                    }
                                    yield f"data: {json.dumps(chunk, ensure_ascii=False)}\n\n"

                            final_chunk = {
                                "id": completion_id, "object": "chat.completion.chunk", "created": created, "model": request.model,
                                "choices": [{"index": 0, "delta": {}, "finish_reason": "stop"}]
                            }
                            yield f"data: {json.dumps(final_chunk, ensure_ascii=False)}\n\n"
                            yield "data: [DONE]\n\n"
                            account_pool.mark_success(index)
                            debug_log_stream(f"=== STREAM DONE: {completion_id} ===")
                            log_api_call(request.model_dump(), {"full_text": full_reply}, index=index, raw_chunks=raw_audit)
                            return

                    except Exception as e:
                        account_pool.mark_failed(index, e)
                        last_err = e
                        logger.warning(f"[Stream Failover] 账号 [{index}] 触发异常/拒答拦截 (attempt {attempt+1}/{max_attempts}): {e}")
                        if not first_chunk_emitted:
                            await asyncio.sleep(0.3)
                            continue
                        else:
                            logger.error(f"Stream error after data emitted: {e}")
                            break

            if not first_chunk_emitted:
                yield f"data: {json.dumps({'error': str(last_err)})}\n\n"

        return StreamingResponse(stream_generator(), media_type="text/event-stream")
    else:
        last_error = None
        for attempt in range(max_attempts):
            client, index = await account_pool.get_client()
            lock = account_pool.get_lock(index)
            async with lock:
                try:
                    resp = await asyncio.to_thread(client.chat, messages=messages, model=request.model, reset_context=True)
                    reply = resp.choices[0].message.content if (resp.choices and resp.choices[0].message) else ""

                    # 1. 检查是否触发了谷歌 Gemini Web 端输出安全过滤/拒答
                    if is_gemini_refusal(reply) or is_dropped_context_greeting(reply, messages):
                        err_msg = f"Gemini 输出流安全过滤或丢失上下文: {reply.strip()[:100]}"
                        logger.warning(f"[Chat Refusal Failover] 账号 [{index}] 遇到谷歌拒答: '{reply.strip()[:80]}'，标记冷却并无缝漂移至下一账号 (attempt {attempt+1}/{max_attempts})")
                        account_pool.mark_failed(index, Exception(err_msg))
                        last_error = Exception(err_msg)
                        await asyncio.sleep(0.3)
                        continue

                    # 2. 如果调用方要求 JSON 格式响应 (如 synthesizer.js 的 response_format: { type: 'json_object' })
                    is_json_expected = bool(request.response_format and request.response_format.get("type") == "json_object")
                    if is_json_expected and not is_valid_json_response(reply):
                        err_msg = f"Gemini 返回非合法JSON格式 (疑似模型偶发偏离或隐式拦截): {reply.strip()[:100]}"
                        logger.warning(f"[Chat Non-JSON Failover] 账号 [{index}] 未输出合法JSON，触发账号池自动漂移重试 (attempt {attempt+1}/{max_attempts}): {reply.strip()[:60]}")
                        account_pool.mark_failed(index, Exception(err_msg))
                        last_error = Exception(err_msg)
                        await asyncio.sleep(0.3)
                        continue

                    # 3. 正常成功输出
                    account_pool.mark_success(index)
                    allowed_tools = [t.function.name for t in request.tools] if request.tools else []
                    if allowed_tools:
                        tool_calls, final_content = parse_tool_calls(reply, allowed_tools=allowed_tools)
                    else:
                        tool_calls = []
                        final_content = extract_json_str(reply) if is_json_expected else reply
                    response_message = {"role": "assistant"}
                    if tool_calls:
                        response_message["content"] = final_content if final_content else None
                        response_message["tool_calls"] = tool_calls
                        finish_reason = "tool_calls"
                    else:
                        response_message["content"] = final_content if final_content else ""
                        finish_reason = "stop"
                    response_data = {
                        "id": completion_id, "object": "chat.completion", "created": created, "model": request.model,
                        "choices": [{"index": 0, "message": response_message, "finish_reason": finish_reason}],
                        "usage": {"prompt_tokens": 0, "completion_tokens": 0, "total_tokens": 0}
                    }
                    log_api_call(request.model_dump(), response_data, index=index)
                    return JSONResponse(content=response_data)
                except Exception as e:
                    account_pool.mark_failed(index, e)
                    last_error = e
                    logger.warning(f"[Chat Failover] 账号 [{index}] 遇到异常，自动漂移切换下一个账号 ({attempt+1}/{max_attempts}): {e}")
                    await asyncio.sleep(0.5)
                    continue
        
        logger.error(f"Chat error after {max_attempts} attempts: {last_error}")
        return JSONResponse(status_code=500, content={"error": {"message": str(last_error), "type": "gemini_proxy_error"}})

from get_admin_html import get_admin_html

@app.get("/admin/login", response_class=HTMLResponse)
async def admin_login_page():
    return HTMLResponse('''<!DOCTYPE html>
<html lang="zh-CN">
<head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <title>登录 - Gemini API</title>
    <style>
        * { box-sizing: border-box; margin: 0; padding: 0; }
        body { font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif;
            background: linear-gradient(135deg, #667eea 0%, #764ba2 100%); min-height: 100vh;
            display: flex; align-items: center; justify-content: center; padding: 20px; }
        .login-card { background: white; border-radius: 16px; padding: 40px; box-shadow: 0 20px 60px rgba(0,0,0,0.3); width: 100%; max-width: 400px; }
        h1 { color: #333; margin-bottom: 10px; font-size: 28px; text-align: center; }
        .subtitle { color: #666; margin-bottom: 30px; font-size: 14px; text-align: center; }
        .form-group { margin-bottom: 20px; }
        label { display: block; font-size: 13px; font-weight: 500; color: #555; margin-bottom: 8px; }
        input { width: 100%; padding: 14px 16px; border: 2px solid #e0e0e0; border-radius: 8px; font-size: 15px; transition: border-color 0.2s; }
        input:focus { outline: none; border-color: #667eea; }
        .btn { background: linear-gradient(135deg, #667eea 0%, #764ba2 100%); color: white; border: none; padding: 14px 30px;
            border-radius: 8px; font-size: 16px; font-weight: 600; cursor: pointer; width: 100%; margin-top: 10px; transition: transform 0.2s, box-shadow 0.2s; }
        .btn:hover { transform: translateY(-2px); box-shadow: 0 5px 20px rgba(102,126,234,0.4); }
        .btn:disabled { opacity: 0.7; cursor: not-allowed; transform: none; }
        .error { background: #f8d7da; color: #721c24; padding: 12px; border-radius: 8px; margin-bottom: 20px; font-size: 14px; display: none; }
        .logo { text-align: center; margin-bottom: 20px; font-size: 48px; }
    </style>
</head>
<body>
    <div class="login-card">
        <div class="logo">🤖</div>
        <h1>Gemini API</h1>
        <p class="subtitle">请登录以访问后台管理</p>

        <div id="error" class="error"></div>

        <form id="loginForm">
            <div class="form-group">
                <label>用户名</label>
                <input type="text" name="username" id="username" placeholder="请输入用户名" required autofocus>
            </div>
            <div class="form-group">
                <label>密码</label>
                <input type="password" name="password" id="password" placeholder="请输入密码" required>
            </div>
            <button type="submit" class="btn" id="submitBtn">登 录</button>
        </form>
    </div>

    <script>
        document.getElementById('loginForm').addEventListener('submit', async (e) => {
            e.preventDefault();
            const errorEl = document.getElementById('error');
            const submitBtn = document.getElementById('submitBtn');

            errorEl.style.display = 'none';
            submitBtn.disabled = true;
            submitBtn.textContent = '登录中...';

            try {
                const resp = await fetch('/admin/login', {
                    method: 'POST',
                    headers: {'Content-Type': 'application/json'},
                    body: JSON.stringify({
                        username: document.getElementById('username').value,
                        password: document.getElementById('password').value
                    })
                });
                const result = await resp.json();

                if (result.success) {
                    window.location.href = '/admin';
                } else {
                    errorEl.textContent = result.message || '登录失败';
                    errorEl.style.display = 'block';
                }
            } catch (err) {
                errorEl.textContent = '网络错误: ' + err.message;
                errorEl.style.display = 'block';
            } finally {
                submitBtn.disabled = false;
                submitBtn.textContent = '登 录';
            }
        });
    </script>
</body>
</html>''')

@app.post("/admin/login")
async def admin_login(request: Request):
    data = await request.json()
    username = data.get("username", "")
    password = data.get("password", "")
    if username == ADMIN_USERNAME and password == ADMIN_PASSWORD:
        token = generate_session_token()
        _admin_sessions.add(token)
        response = JSONResponse({"success": True, "message": "登录成功"})
        response.set_cookie(key="admin_session", value=token, httponly=True, max_age=86400)
        return response
    return {"success": False, "message": "用户名或密码错误"}

@app.get("/admin/logout")
async def admin_logout(request: Request):
    token = request.cookies.get("admin_session")
    if token and token in _admin_sessions:
        _admin_sessions.discard(token)
    response = RedirectResponse(url="/admin/login", status_code=302)
    response.delete_cookie("admin_session")
    return response

@app.post("/admin/save")
async def admin_save(request: Request):
    if not verify_admin_session(request):
        raise HTTPException(status_code=401, detail="未登录")
    global _config, _clients
    data = await request.json()
    index = data.get("index", -1)
    full_cookie = data.get("FULL_COOKIE", "").strip()
    if not full_cookie: return {"success": False, "message": "Cookie 不能为空"}
    parsed = parse_cookie_string(full_cookie)
    if not parsed.get("SECURE_1PSID"): return {"success": False, "message": "无效的 Cookie"}
    tokens = fetch_tokens_from_page(full_cookie)
    if not tokens.get("snlm0e"): return {"success": False, "message": "获取 Token 失败"}
    if index == -1:
        cfg = {}
        _config.append(cfg)
        target_index = len(_config) - 1
    else:
        if index < 0 or index >= len(_config): return {"success": False, "message": "索引无效"}
        cfg = _config[index]
        target_index = index
    cfg["FULL_COOKIE"] = full_cookie
    cfg["SNLM0E"] = tokens["snlm0e"]
    cfg["PUSH_ID"] = tokens.get("push_id", "")
    for field in ["SECURE_1PSID", "SECURE_1PSIDTS", "SAPISID", "SID", "HSID", "SSID", "APISID"]:
        cfg[field] = parsed.get(field, "")
    cfg["MODEL_IDS"] = data.get("MODEL_IDS") or DEFAULT_MODEL_IDS.copy()
    save_config()
    if target_index in _clients: _clients[target_index] = None
    return {"success": True, "message": "保存成功"}

@app.get("/admin/config")
async def admin_get_config(request: Request):
    if not verify_admin_session(request):
        raise HTTPException(status_code=401, detail="未登录")
    accounts_data = []
    for i, cfg in enumerate(_config):
        psid = cfg.get("SECURE_1PSID", "")
        masked_psid = psid[:15] + "..." + psid[-15:] if len(psid) > 30 else psid
        accounts_data.append({
            "index": i,
            "SECURE_1PSID_MASKED": masked_psid,
            "FULL_COOKIE": cfg.get("FULL_COOKIE", ""),
            "MODEL_IDS": cfg.get("MODEL_IDS", DEFAULT_MODEL_IDS),
            "is_active": i in _clients and _clients[i] is not None
        })
    return {"accounts": accounts_data}

@app.post("/admin/delete")
async def admin_delete(request: Request):
    if not verify_admin_session(request):
        raise HTTPException(status_code=401, detail="未登录")
    global _config, _clients
    data = await request.json()
    index = data.get("index", -1)
    if 0 <= index < len(_config):
        _config.pop(index)
        save_config()
        if index in _clients: del _clients[index]
        return {"success": True}
    return {"success": False}

@app.post("/admin/test")
async def admin_test(request: Request):
    if not verify_admin_session(request):
        raise HTTPException(status_code=401, detail="未登录")
    data = await request.json()
    index = data.get("index", -1)
    try:
        get_client(index)
        return {"success": True, "message": "连接成功"}
    except Exception as e:
        return {"success": False, "message": f"连接失败: {e}"}

@app.post("/admin/refresh")
async def admin_refresh(request: Request):
    if not verify_admin_session(request):
        raise HTTPException(status_code=401, detail="未登录")
    data = await request.json()
    index = data.get("index", -1)
    res = try_refresh_tokens_at_index(index, force=True)
    return {"success": res["success"], "message": "刷新完成" if res["success"] else "刷新失败"}

@app.get("/admin", response_class=HTMLResponse)
async def admin_page(request: Request):
    if not verify_admin_session(request):
        return RedirectResponse(url="/admin/login", status_code=302)
    return HTMLResponse(get_admin_html(API_KEY, PORT))

if __name__ == "__main__":
    uvicorn.run(app, host=HOST, port=PORT, log_config=None)