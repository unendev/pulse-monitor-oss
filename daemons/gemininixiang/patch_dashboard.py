import re

with open("server.py", "r", encoding="utf-8") as f:
    content = f.read()

# 1. 在 </style> 前添加 spin 动画
content = content.replace(
    "    </style>",
    "        @keyframes spin { to { transform: rotate(360deg); } }\n    </style>"
)

# 2. 在 h1 后添加 Tab 导航
content = content.replace(
    "            <h1>🤖 Gemini API 配置</h1>\n            <p class=\"subtitle\">配置 Google Gemini 的认证信息，保存后即可调用 API <a href=\"/admin/logout\" style=\"float:right;color:#667eea;text-decoration:none;\">退出登录</a></p>",
    """            <h1>🤖 Gemini API 配置</h1>
            <p class="subtitle">配置 Google Gemini 的认证信息，保存后即可调用 API <a href="/admin/logout" style="float:right;color:#667eea;text-decoration:none;">退出登录</a></p>
            
            <div class="tabs" style="display:flex;gap:0;border-bottom:2px solid #eee;margin:20px 0;">
                <button class="tab-btn active" onclick="switchTab('config')" id="tab-btn-config" style="flex:1;padding:12px;background:none;border:none;border-bottom:3px solid #667eea;color:#667eea;font-weight:600;cursor:pointer;font-size:14px;">⚙️ 配置</button>
                <button class="tab-btn" onclick="switchTab('logs')" id="tab-btn-logs" style="flex:1;padding:12px;background:none;border:none;border-bottom:3px solid transparent;color:#666;cursor:pointer;font-size:14px;">📋 请求日志</button>
            </div>"""
)

# 3. 在第一个 info-box 前包裹 configPanel
content = content.replace(
    "            \n            <div class=\"info-box\">",
    "            \n            <div id=\"configPanel\">\n            <div class=\"info-box\">"
)

# 4. 在 api-info 结束后插入 logsPanel
old_ending = """            </div>
        </div>
    </div>
    
    <!-- 图片放大模态框 -->"""
new_ending = """            </div>
            </div> <!-- end configPanel -->
            
            <div id="logsPanel" style="display:none;">
                <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:15px;">
                    <h3 style="font-size:16px;color:#333;">📋 API 请求日志</h3>
                    <div style="display:flex;gap:10px;align-items:center;">
                        <span id="logCount" style="font-size:12px;color:#666;">加载中...</span>
                        <button onclick="loadLogs()" style="padding:6px 14px;background:#667eea;color:white;border:none;border-radius:6px;cursor:pointer;font-size:12px;">🔄 刷新</button>
                    </div>
                </div>
                <div style="margin-bottom:15px;display:flex;gap:10px;flex-wrap:wrap;">
                    <input type="text" id="logFilter" placeholder="筛选模型或内容..." oninput="renderLogs()" style="flex:1;min-width:200px;padding:8px 12px;border:2px solid #e0e0e0;border-radius:6px;font-size:13px;">
                    <select id="logTypeFilter" onchange="renderLogs()" style="padding:8px 12px;border:2px solid #e0e0e0;border-radius:6px;font-size:13px;background:white;">
                        <option value="all">全部类型</option>
                        <option value="api">API 请求</option>
                        <option value="internal">内部请求</option>
                    </select>
                    <select id="logStatusFilter" onchange="renderLogs()" style="padding:8px 12px;border:2px solid #e0e0e0;border-radius:6px;font-size:13px;background:white;">
                        <option value="all">全部状态</option>
                        <option value="success">成功</option>
                        <option value="error">错误</option>
                    </select>
                </div>
                <div id="logsTable" style="max-height:500px;overflow-y:auto;border:1px solid #e0e0e0;border-radius:8px;">
                    <div style="padding:40px;text-align:center;color:#999;">点击刷新加载日志...</div>
                </div>
            </div>
        </div>
    </div>
    
    <!-- 图片放大模态框 -->"""
content = content.replace(old_ending, new_ending)

# 5. 在 <script> 内插入 JS
content = content.replace(
    "    <script>\n        // 图片放大功能",
    """    <script>
        // Tab 切换
        function switchTab(tab) {
            document.getElementById('configPanel').style.display = tab === 'config' ? 'block' : 'none';
            document.getElementById('logsPanel').style.display = tab === 'logs' ? 'block' : 'none';
            document.getElementById('tab-btn-config').style.borderBottomColor = tab === 'config' ? '#667eea' : 'transparent';
            document.getElementById('tab-btn-config').style.color = tab === 'config' ? '#667eea' : '#666';
            document.getElementById('tab-btn-logs').style.borderBottomColor = tab === 'logs' ? '#667eea' : 'transparent';
            document.getElementById('tab-btn-logs').style.color = tab === 'logs' ? '#667eea' : '#666';
            if (tab === 'logs') loadLogs();
        }
        
        let allLogs = [];
        async function loadLogs() {
            const table = document.getElementById('logsTable');
            table.innerHTML = '<div style="padding:40px;text-align:center;"><div style="display:inline-block;width:24px;height:24px;border:3px solid #667eea;border-top-color:transparent;border-radius:50%;animation:spin 1s linear infinite;"></div><p style="margin-top:10px;color:#666;">加载中...</p></div>';
            try {
                const resp = await fetch('/admin/logs', {credentials: 'same-origin'});
                if (!resp.ok) throw new Error('加载失败');
                const data = await resp.json();
                allLogs = data.logs || [];
                renderLogs();
            } catch (e) {
                table.innerHTML = '<div style="padding:40px;text-align:center;color:#e74c3c;">❌ 加载日志失败: ' + e.message + '</div>';
            }
        }
        function renderLogs() {
            const filter = document.getElementById('logFilter').value.toLowerCase();
            const typeFilter = document.getElementById('logTypeFilter').value;
            const statusFilter = document.getElementById('logStatusFilter').value;
            const filtered = allLogs.filter(log => {
                if (typeFilter !== 'all' && log.type !== typeFilter) return false;
                if (statusFilter !== 'all' && log.status !== statusFilter) return false;
                if (filter) {
                    const text = (log.model + ' ' + log.prompt + ' ' + log.error).toLowerCase();
                    if (!text.includes(filter)) return false;
                }
                return true;
            });
            document.getElementById('logCount').textContent = '共 ' + filtered.length + ' 条记录';
            if (filtered.length === 0) {
                document.getElementById('logsTable').innerHTML = '<div style="padding:40px;text-align:center;color:#999;">暂无匹配记录</div>';
                return;
            }
            let html = '<table style="width:100%;border-collapse:collapse;font-size:12px;"><thead style="position:sticky;top:0;background:#f8f9fa;z-index:1;"><tr>' +
                '<th style="padding:10px;border-bottom:2px solid #e0e0e0;text-align:left;width:160px;">时间</th>' +
                '<th style="padding:10px;border-bottom:2px solid #e0e0e0;text-align:left;width:80px;">类型</th>' +
                '<th style="padding:10px;border-bottom:2px solid #e0e0e0;text-align:left;width:100px;">模型</th>' +
                '<th style="padding:10px;border-bottom:2px solid #e0e0e0;text-align:left;">提示词</th>' +
                '<th style="padding:10px;border-bottom:2px solid #e0e0e0;text-align:center;width:60px;">状态</th>' +
                '<th style="padding:10px;border-bottom:2px solid #e0e0e0;text-align:right;width:70px;">Tokens</th>' +
                '</tr></thead><tbody>';
            filtered.forEach(log => {
                const time = new Date(log.timestamp).toLocaleString('zh-CN');
                const typeBadge = log.type === 'internal' ? '<span style="background:#fff3cd;color:#856404;padding:2px 6px;border-radius:4px;font-size:11px;">内部</span>' : '<span style="background:#d4edda;color:#155724;padding:2px 6px;border-radius:4px;font-size:11px;">API</span>';
                const statusBadge = log.status === 'error' ? '<span style="color:#e74c3c;font-weight:600;">❌</span>' : '<span style="color:#28a745;font-weight:600;">✅</span>';
                const prompt = log.prompt ? (log.prompt.length > 80 ? log.prompt.substring(0, 80) + '...' : log.prompt) : '-';
                html += '<tr style="border-bottom:1px solid #f0f0f0;">' +
                    '<td style="padding:8px 10px;color:#666;font-family:monospace;font-size:11px;">' + time + '</td>' +
                    '<td style="padding:8px 10px;">' + typeBadge + '</td>' +
                    '<td style="padding:8px 10px;font-family:monospace;color:#333;">' + (log.model || '-') + '</td>' +
                    '<td style="padding:8px 10px;color:#333;max-width:300px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;" title="' + (log.prompt || '').replace(/"/g, '"') + '">' + prompt + '</td>' +
                    '<td style="padding:8px 10px;text-align:center;">' + statusBadge + '</td>' +
                    '<td style="padding:8px 10px;text-align:right;font-family:monospace;color:#666;">' + (log.tokens || '-') + '</td>' +
                    '</tr>';
            });
            html += '</tbody></table>';
            document.getElementById('logsTable').innerHTML = html;
        }
        
        // 图片放大功能"""
)

# 6. 添加 /admin/logs 路由
route_code = '''\n\n@app.get("/admin/logs")
async def admin_logs(request: Request):
    if not verify_admin_session(request):
        raise HTTPException(status_code=401, detail="未登录")
    entries = []
    if os.path.exists("api_logs.json"):
        with open("api_logs.json", "r", encoding="utf-8") as f:
            content = f.read()
        for block in content.split("\\n---\\n"):
            block = block.strip()
            if not block:
                continue
            try:
                entry = json.loads(block)
                req_data = entry.get("request", {})
                resp_data = entry.get("response", {})
                is_internal = entry.get("type") == "gemini_internal"
                prompt = ""
                if is_internal:
                    prompt = req_data.get("text", "")[:200]
                else:
                    messages = req_data.get("messages", [])
                    if messages and isinstance(messages, list):
                        first = messages[0]
                        if isinstance(first, dict):
                            content_val = first.get("content", "")
                            if isinstance(content_val, str):
                                prompt = content_val[:200]
                            elif isinstance(content_val, list) and content_val:
                                text_parts = [p.get("text", "") for p in content_val if isinstance(p, dict) and p.get("type") == "text"]
                                prompt = "".join(text_parts)[:200]
                model = req_data.get("model", "")
                tokens = 0
                if not is_internal and resp_data.get("usage"):
                    tokens = resp_data["usage"].get("total_tokens", 0)
                entries.append({
                    "timestamp": entry.get("timestamp", ""),
                    "type": "internal" if is_internal else "api",
                    "model": model,
                    "prompt": prompt,
                    "status": "error" if entry.get("error") else "success",
                    "error": str(entry.get("error", ""))[:100],
                    "tokens": tokens,
                    "stream": req_data.get("stream", False) if not is_internal else False,
                })
            except Exception:
                continue
    return {"logs": entries[-200:][::-1]}
'''

# 插入到 admin_get_config 后面
insert_marker = '''@app.get("/admin/config")
async def admin_get_config(request: Request):
    if not verify_admin_session(request):
        raise HTTPException(status_code=401, detail="未登录")
    return _config
'''
content = content.replace(insert_marker, insert_marker + route_code)

with open("server.py", "w", encoding="utf-8") as f:
    f.write(content)

print("✅ Dashboard patched successfully")
