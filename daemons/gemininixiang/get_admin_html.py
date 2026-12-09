def get_admin_html(API_KEY="sk-geminixxxxx", PORT=8300):
    return '''<!DOCTYPE html>
<html lang="zh-CN">
<head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <title>Gemini API 多账号管理后台</title>
    <link href="https://cdn.jsdelivr.net/npm/remixicon@3.5.0/fonts/remixicon.css" rel="stylesheet">
    <style>
        :root {
            --primary: #6366f1;
            --primary-hover: #4f46e5;
            --bg: #f8fafc;
            --card-bg: #ffffff;
            --text-main: #1e293b;
            --text-muted: #64748b;
            --success: #10b981;
            --danger: #ef4444;
            --warning: #f59e0b;
            --border: #e2e8f0;
        }

        * { box-sizing: border-box; margin: 0; padding: 0; }
        body { 
            font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif;
            background-color: var(--bg);
            color: var(--text-main);
            line-height: 1.5;
        }

        .container { max-width: 1100px; margin: 0 auto; padding: 40px 20px; }
        
        header { 
            display: flex; 
            justify-content: space-between; 
            align-items: center; 
            margin-bottom: 32px;
        }

        .logo-area h1 { font-size: 24px; font-weight: 700; display: flex; align-items: center; gap: 10px; }
        .logo-area h1 i { color: var(--primary); font-size: 28px; }
        .logo-area p { color: var(--text-muted); font-size: 14px; margin-top: 4px; }

        .header-actions { display: flex; gap: 12px; }

        /* Button Styles */
        .btn {
            display: inline-flex;
            align-items: center;
            gap: 8px;
            padding: 10px 18px;
            border-radius: 8px;
            font-size: 14px;
            font-weight: 600;
            cursor: pointer;
            transition: all 0.2s;
            border: 1px solid transparent;
        }
        .btn-primary { background-color: var(--primary); color: white; }
        .btn-primary:hover { background-color: var(--primary-hover); }
        .btn-outline { background-color: white; border-color: var(--border); color: var(--text-main); }
        .btn-outline:hover { background-color: #f1f5f9; }
        .btn-danger { background-color: #fef2f2; color: var(--danger); border-color: #fee2e2; }
        .btn-danger:hover { background-color: #fee2e2; }
        .btn-ghost { background: transparent; color: var(--text-muted); padding: 6px; }
        .btn-ghost:hover { color: var(--text-main); background: #f1f5f9; }

        /* Stats Grid */
        .stats-grid {
            display: grid;
            grid-template-columns: repeat(auto-fit, min-minmax(240px, 1fr));
            gap: 20px;
            margin-bottom: 32px;
        }
        .stat-card {
            background: var(--card-bg);
            padding: 24px;
            border-radius: 16px;
            box-shadow: 0 1px 3px rgba(0,0,0,0.1);
            border: 1px solid var(--border);
        }
        .stat-card .label { font-size: 13px; color: var(--text-muted); font-weight: 500; }
        .stat-card .value { font-size: 24px; font-weight: 700; margin-top: 8px; }
        .stat-card .value span { font-size: 14px; font-weight: 500; margin-left: 4px; }

        /* Account Cards */
        .account-list {
            display: grid;
            grid-template-columns: repeat(auto-fill, minmax(340px, 1fr));
            gap: 24px;
        }
        .account-card {
            background: var(--card-bg);
            border-radius: 16px;
            border: 1px solid var(--border);
            overflow: hidden;
            transition: transform 0.2s, box-shadow 0.2s;
            position: relative;
        }
        .account-card:hover { transform: translateY(-4px); box-shadow: 0 12px 24px rgba(0,0,0,0.05); }
        
        .card-header {
            padding: 20px;
            border-bottom: 1px solid var(--border);
            display: flex;
            justify-content: space-between;
            align-items: flex-start;
        }
        .account-info h3 { font-size: 16px; font-weight: 600; }
        .account-info p { font-size: 12px; color: var(--text-muted); font-family: monospace; margin-top: 4px; }
        
        .badge {
            font-size: 11px;
            font-weight: 700;
            padding: 4px 10px;
            border-radius: 20px;
            text-transform: uppercase;
        }
        .badge-success { background: #dcfce7; color: #166534; }
        .badge-warning { background: #fef9c3; color: #854d0e; }
        .badge-danger { background: #fee2e2; color: #991b1b; }

        .card-body { padding: 20px; }
        .card-body .meta-item {
            display: flex;
            justify-content: space-between;
            font-size: 13px;
            margin-bottom: 10px;
        }
        .meta-item .key { color: var(--text-muted); }
        .meta-item .val { font-weight: 500; }

        .card-footer {
            padding: 16px 20px;
            background: #f8fafc;
            border-top: 1px solid var(--border);
            display: flex;
            justify-content: flex-end;
            gap: 8px;
        }

        /* Modal */
        .modal-overlay {
            position: fixed;
            top: 0; left: 0; right: 0; bottom: 0;
            background: rgba(0,0,0,0.5);
            display: none;
            justify-content: center;
            align-items: center;
            z-index: 1000;
            backdrop-filter: blur(4px);
        }
        .modal {
            background: white;
            border-radius: 20px;
            width: 100%;
            max-width: 600px;
            max-height: 90vh;
            overflow-y: auto;
            box-shadow: 0 25px 50px -12px rgba(0,0,0,0.25);
        }
        .modal-header {
            padding: 24px;
            border-bottom: 1px solid var(--border);
            display: flex;
            justify-content: space-between;
            align-items: center;
        }
        .modal-body { padding: 24px; }
        .form-group { margin-bottom: 20px; }
        .form-group label { display: block; font-size: 14px; font-weight: 600; margin-bottom: 8px; }
        .form-group textarea, .form-group input {
            width: 100%;
            padding: 12px;
            border: 1px solid var(--border);
            border-radius: 10px;
            font-size: 14px;
            transition: border-color 0.2s;
        }
        .form-group textarea:focus, .form-group input:focus {
            outline: none;
            border-color: var(--primary);
            box-shadow: 0 0 0 3px rgba(99, 102, 241, 0.1);
        }
        .modal-footer {
            padding: 20px 24px;
            border-top: 1px solid var(--border);
            display: flex;
            justify-content: flex-end;
            gap: 12px;
        }

        /* Toast */
        #toast-container {
            position: fixed;
            bottom: 24px;
            right: 24px;
            z-index: 2000;
        }
        .toast {
            padding: 12px 24px;
            background: #1e293b;
            color: white;
            border-radius: 10px;
            margin-top: 10px;
            box-shadow: 0 10px 15px -3px rgba(0,0,0,0.1);
            display: flex;
            align-items: center;
            gap: 10px;
            animation: slideIn 0.3s ease-out;
        }
        @keyframes slideIn { from { transform: translateX(100%); opacity: 0; } to { transform: translateX(0); opacity: 1; } }

        /* Loading */
        .loader { width: 20px; height: 20px; border: 3px solid #f3f3f3; border-top: 3px solid var(--primary); border-radius: 50%; animation: spin 1s linear infinite; display: inline-block; }
        @keyframes spin { 0% { transform: rotate(0deg); } 100% { transform: rotate(360deg); } }

        .empty-state {
            grid-column: 1 / -1;
            padding: 80px 0;
            text-align: center;
            background: white;
            border-radius: 16px;
            border: 2px dashed var(--border);
        }
        .empty-state i { font-size: 48px; color: var(--text-muted); }
        .empty-state p { margin-top: 16px; color: var(--text-muted); }
    </style>
</head>
<body>
    <div class="container">
        <header>
            <div class="logo-area">
                <h1><i class="ri-robot-2-line"></i> Gemini API Panel</h1>
                <p>多账户负载均衡 · 自动保活刷新 · 故障无缝转移</p>
            </div>
            <div class="header-actions">
                <button class="btn btn-outline" onclick="window.open('/admin/logout', '_self')">
                    <i class="ri-logout-box-r-line"></i> 退出
                </button>
                <button class="btn btn-primary" onclick="openAddModal()">
                    <i class="ri-add-line"></i> 添加账号
                </button>
            </div>
        </header>

        <div class="stats-grid">
            <div class="stat-card">
                <div class="label">运行状态</div>
                <div class="value" id="total-accounts">0 <span>个账号</span></div>
            </div>
            <div class="stat-card">
                <div class="label">当前 API 密钥</div>
                <div class="value" style="font-size: 16px; font-family: monospace;" id="api-key-display">---</div>
            </div>
            <div class="stat-card">
                <div class="label">轮询策略</div>
                <div class="value" style="font-size: 18px;">顺序轮询 (Round Robin)</div>
            </div>
        </div>

        <div class="account-list" id="account-list">
            <!-- Accounts will be injected here -->
            <div class="empty-state">
                <div class="loader"></div>
                <p>正在加载账号列表...</p>
            </div>
        </div>

        <div class="api-info-section" style="margin-top: 40px;">
             <div class="stat-card" style="background: #eff6ff; border-color: #bfdbfe;">
                <h4 style="margin-bottom: 12px; display: flex; align-items: center; gap: 8px;">
                    <i class="ri-information-line"></i> 接口信息
                </h4>
                <div style="font-size: 14px; line-height: 2;">
                    <div>Base URL: <code id="base-url-text"></code></div>
                    <div>模型列表: <code>gemini-3.0-flash</code>, <code>gemini-3.0-pro</code>, <code>gemini-3.0-flash-thinking</code></div>
                </div>
             </div>
        </div>
    </div>

    <!-- Edit/Add Modal -->
    <div class="modal-overlay" id="account-modal">
        <div class="modal">
            <div class="modal-header">
                <h2 id="modal-title">添加新账号</h2>
                <button class="btn btn-ghost" onclick="closeModal()"><i class="ri-close-line"></i></button>
            </div>
            <div class="modal-body">
                <form id="account-form">
                    <input type="hidden" id="account-index" value="-1">
                    <div class="form-group">
                        <label>浏览器 Cookie (完整)</label>
                        <textarea id="full-cookie" rows="8" placeholder="粘贴从 gemini.google.com 复制的完整 Cookie 字符串..." required></textarea>
                        <p style="font-size: 11px; color: var(--text-muted); margin-top: 8px;">
                            * 系统将自动从 Cookie 中提取认证 Token、PUSH_ID 以及可用模型列表。
                        </p>
                    </div>
                    
                    <div style="background: #f8fafc; padding: 15px; border-radius: 12px; margin-bottom: 20px;">
                        <h4 style="font-size: 13px; margin-bottom: 10px;">高级配置 (可选)</h4>
                        <div class="form-group" style="margin-bottom: 10px;">
                            <label style="font-size: 12px;">Flash 模型 ID</label>
                            <input type="text" id="model-flash" placeholder="默认自动获取">
                        </div>
                        <div class="form-group" style="margin-bottom: 10px;">
                            <label style="font-size: 12px;">Pro 模型 ID</label>
                            <input type="text" id="model-pro" placeholder="默认自动获取">
                        </div>
                    </div>
                </form>
            </div>
            <div class="modal-footer">
                <button class="btn btn-outline" onclick="closeModal()">取消</button>
                <button class="btn btn-primary" id="save-btn" onclick="saveAccount()">保存账号</button>
            </div>
        </div>
    </div>

    <div id="toast-container"></div>

    <script>
        let accounts = [];
        const API_KEY = "''' + API_KEY + '''";
        const PORT = ''' + str(PORT) + ''';
        
        document.getElementById('api-key-display').textContent = API_KEY;
        document.getElementById('base-url-text').textContent = location.origin + '/v1';

        async function fetchAccounts() {
            try {
                const res = await fetch('/admin/config');
                if (res.status === 401) {
                    window.location.href = '/admin/login';
                    return;
                }
                const data = await res.json();
                accounts = data.accounts || [];
                renderAccounts();
                updateStats();
            } catch (err) {
                showToast('获取账号列表失败', 'danger');
            }
        }

        function updateStats() {
            document.getElementById('total-accounts').innerHTML = `${accounts.length} <span>个账号</span>`;
        }

        function renderAccounts() {
            const container = document.getElementById('account-list');
            if (accounts.length === 0) {
                container.innerHTML = `
                    <div class="empty-state">
                        <i class="ri-user-add-line"></i>
                        <p>暂无配置账号，请点击右上角添加</p>
                    </div>
                `;
                return;
            }

            container.innerHTML = accounts.map((acc, i) => `
                <div class="account-card">
                    <div class="card-header">
                        <div class="account-info">
                            <h3>账号 #${acc.index + 1}</h3>
                            <p>${acc.SECURE_1PSID_MASKED || '未提取 ID'}</p>
                        </div>
                        <span class="badge ${acc.is_active ? 'badge-success' : 'badge-warning'}">
                            ${acc.is_active ? '活跃中' : '待就绪'}
                        </span>
                    </div>
                    <div class="card-body">
                        <div class="meta-item">
                            <span class="key">模型支持</span>
                            <span class="val">${acc.MODELS ? acc.MODELS.length : 0} 个</span>
                        </div>
                    </div>
                    <div class="card-footer">
                        <button class="btn btn-ghost" onclick="testAccount(${acc.index})" title="测试连接">
                            <i class="ri-shield-check-line"></i>
                        </button>
                        <button class="btn btn-ghost" onclick="refreshAccount(${acc.index})" title="强制刷新 Token">
                            <i class="ri-refresh-line"></i>
                        </button>
                        <button class="btn btn-ghost" onclick="openEditModal(${acc.index})" title="编辑">
                            <i class="ri-edit-line"></i>
                        </button>
                        <button class="btn btn-ghost" style="color: var(--danger)" onclick="deleteAccount(${acc.index})" title="删除">
                            <i class="ri-delete-bin-line"></i>
                        </button>
                    </div>
                </div>
            `).join('');
        }

        function openAddModal() {
            document.getElementById('modal-title').textContent = '添加新账号';
            document.getElementById('account-index').value = '-1';
            document.getElementById('full-cookie').value = '';
            document.getElementById('model-flash').value = '';
            document.getElementById('model-pro').value = '';
            document.getElementById('account-modal').style.display = 'flex';
        }

        function openEditModal(index) {
            const acc = accounts.find(a => a.index === index);
            if (!acc) return;
            
            document.getElementById('modal-title').textContent = `编辑账号 #${index + 1}`;
            document.getElementById('account-index').value = index;
            document.getElementById('full-cookie').value = acc.FULL_COOKIE || '';
            document.getElementById('model-flash').value = acc.MODEL_IDS?.flash || '';
            document.getElementById('model-pro').value = acc.MODEL_IDS?.pro || '';
            document.getElementById('account-modal').style.display = 'flex';
        }

        function closeModal() {
            document.getElementById('account-modal').style.display = 'none';
        }

        async function saveAccount() {
            const btn = document.getElementById('save-btn');
            const index = parseInt(document.getElementById('account-index').value);
            const cookie = document.getElementById('full-cookie').value.trim();
            
            if (!cookie) {
                showToast('请填写 Cookie', 'warning');
                return;
            }

            btn.disabled = true;
            btn.innerHTML = '<div class="loader"></div> 保存中...';

            try {
                const res = await fetch('/admin/save', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({
                        index: index,
                        FULL_COOKIE: cookie,
                        MODEL_IDS: {
                            flash: document.getElementById('model-flash').value,
                            pro: document.getElementById('model-pro').value
                        }
                    })
                });
                const result = await res.json();
                if (result.success) {
                    showToast(result.message, 'success');
                    closeModal();
                    fetchAccounts();
                } else {
                    showToast(result.message, 'danger');
                }
            } catch (err) {
                showToast('保存失败', 'danger');
            } finally {
                btn.disabled = false;
                btn.textContent = '保存账号';
            }
        }

        async function deleteAccount(index) {
            if (!confirm(`确定要删除账号 #${index + 1} 吗？`)) return;
            try {
                const res = await fetch('/admin/delete', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ index })
                });
                const result = await res.json();
                if (result.success) {
                    showToast('账号已删除');
                    fetchAccounts();
                }
            } catch (err) {
                showToast('删除失败', 'danger');
            }
        }

        async function testAccount(index) {
            showToast(`正在测试账号 #${index + 1}...`);
            try {
                const res = await fetch('/admin/test', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ index })
                });
                const result = await res.json();
                showToast(result.message, result.success ? 'success' : 'danger');
                fetchAccounts();
            } catch (err) {
                showToast('测试请求失败', 'danger');
            }
        }

        async function refreshAccount(index) {
            showToast(`正在尝试刷新账号 #${index + 1} 的 Token...`);
            try {
                const res = await fetch('/admin/refresh', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ index })
                });
                const result = await res.json();
                showToast(result.message, result.success ? 'success' : 'danger');
                fetchAccounts();
            } catch (err) {
                showToast('刷新请求失败', 'danger');
            }
        }

        function showToast(msg, type = 'info') {
            const container = document.getElementById('toast-container');
            const toast = document.createElement('div');
            toast.className = 'toast';
            
            let icon = 'ri-information-line';
            if (type === 'success') icon = 'ri-checkbox-circle-line';
            if (type === 'danger') icon = 'ri-error-warning-line';
            if (type === 'warning') icon = 'ri-alert-line';
            
            toast.innerHTML = `<i class="${icon}"></i> ${msg}`;
            container.appendChild(toast);
            setTimeout(() => {
                toast.style.opacity = '0';
                setTimeout(() => toast.remove(), 300);
            }, 3000);
        }

        // Init
        fetchAccounts();
    </script>
</body>
</html>'''