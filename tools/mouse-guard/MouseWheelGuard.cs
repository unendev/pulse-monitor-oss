using System;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Windows.Forms;
using Microsoft.Win32;

namespace MouseWheelGuard
{
    static class Program
    {
        private const int WH_MOUSE_LL = 14;
        private const int WH_KEYBOARD_LL = 13;
        private const int WM_KEYDOWN = 0x0100;
        private const int WM_KEYUP = 0x0101;
        private const int WM_SYSKEYDOWN = 0x0104;
        private const int WM_SYSKEYUP = 0x0105;
        private const int VK_F7 = 0x76;
        private const int VK_F24 = 0x87;
        private const int VK_BROWSER_BACK = 0xA6;
        private static int _kbHookErr = 0;
        private static int _mouseHookErr = 0;
        private static int _selfTestF24Hits = 0;
        private const int WM_MOUSEWHEEL = 0x020A;
        private const int WM_XBUTTONDOWN = 0x020B;
        private const int WM_XBUTTONUP = 0x020C;
        private const int XBUTTON1 = 0x0001; // 后侧键 (Back)
        private const int SIDE_KEY_LONG_PRESS_MS = 350;
        private const int THRESHOLD_DELTA = 400; // 人类物理单包搓动一般为 120/240，>=400 判定为硬件脉冲暴冲
        private const int CHATTER_TIME_MS = 140; // 人类单指刻意换向生理极限至少需要 160ms~200ms。140ms 窗口可 100% 免疫正常滚动，且彻底吃透机械簧片微观抖动与 Windows 15.6ms 时钟量化

        private static LowLevelMouseProc _proc = HookCallback;
        private static LowLevelKeyboardProc _kbProc = KeyboardHookCallback;
        private static IntPtr _hookID = IntPtr.Zero;
        private static IntPtr _kbHookID = IntPtr.Zero;
        private static NotifyIcon _trayIcon;
        private static int _interceptCount = 0;
        private static int _maxDelta = 0;
        private static MenuItem _countItem;
        private static MenuItem _sideKeyModeItem;
        private static MenuItem _autoStartItem;
        private static Control _uiSyncControl; // 保证所有 Win32 钩子与系统事件绝对运行在 UI 消息循环线程上

        // 后侧键短按/长按状态机
        private static bool _sideKeyMacroEnabled = true;
        private static bool _x1Down = false;
        private static bool _x1LongTriggered = false;
        private static System.Windows.Forms.Timer _sideKeyTimer;

        // 统一归拢到 Pulse Monitor 数据目录
        private static string _baseDir;
        private static string LogFilePath;
        private static string StatusFilePath;

        private const string RUN_KEY = @"Software\Microsoft\Windows\CurrentVersion\Run";
        private const string APP_NAME = "PulseMonitor_MouseGuard";

        // 状态机记录（用于检测机械反跳 Chatter）
        private static int _lastDelta = 0;
        private static uint _lastTime = 0;
        private static uint _lastBlockedTime = 0; // 上次拦截反跳的时间戳，用于防御连环微振反弹 (Double/Triple Bounce)
        private static int _consecutiveSameDir = 0;

        [STAThread]
        static void Main()
        {
            // 初始化标准路径
            string exeDir = Path.GetDirectoryName(Assembly.GetExecutingAssembly().Location);
            string pulseMonitorDataLogs = @"D:\Study\Vue-\pulse-monitor\data\logs";
            if (Directory.Exists(pulseMonitorDataLogs))
            {
                _baseDir = pulseMonitorDataLogs;
            }
            else
            {
                _baseDir = Path.Combine(exeDir, "logs");
                if (!Directory.Exists(_baseDir)) Directory.CreateDirectory(_baseDir);
            }

            LogFilePath = Path.Combine(_baseDir, "mouse_guard_audit.log");
            StatusFilePath = Path.Combine(_baseDir, "mouse_guard_status.json");

            // 隔离桌面守卫：若被无头/沙箱子会话 (如 exebox-*) 拉起，直接退出，避免抢占全局互斥锁导致真实桌面实例无法启动
            string currentDesktop = GetCurrentDesktopName();
            if (!string.Equals(currentDesktop, "Default", StringComparison.OrdinalIgnoreCase))
            {
                return;
            }

            AppDomain.CurrentDomain.UnhandledException += (s, e) => {
                try {
                    File.AppendAllText(LogFilePath, "\n[FATAL ERROR] " + e.ExceptionObject.ToString() + "\n", Encoding.UTF8);
                } catch { }
            };

            // 从现存日志反查历史拦截次数和最大 Delta
            InitStatsFromLog();

            bool createdNew;
            using (var mutex = new Mutex(true, "Global_PulseMonitor_MouseWheelGuard_Mutex", out createdNew))
            {
                if (!createdNew)
                {
                    // 已在运行中，直接更新一下状态退出
                    return;
                }

                Application.EnableVisualStyles();
                Application.SetCompatibleTextRenderingDefault(false);

                // 注册自启保障
                EnsureAutoStartRegistered();

                // 创建主线程 UI 隐藏同步控件（锚定 UI 线程消息循环）
                _uiSyncControl = new Control();
                IntPtr forceHandle = _uiSyncControl.Handle;

                // 初始化后侧键长按检测定时器（运行于 UI 主线程）
                _sideKeyTimer = new System.Windows.Forms.Timer();
                _sideKeyTimer.Interval = SIDE_KEY_LONG_PRESS_MS;
                _sideKeyTimer.Tick += (s, e) => {
                    _sideKeyTimer.Stop();
                    if (_x1Down && !_x1LongTriggered)
                    {
                        _x1LongTriggered = true;
                        SendEnterKey();
                    }
                };

                // 监听系统电源事件：使用 UI 线程安全调度，确保睡眠苏醒后绝对重新挂接
                SystemEvents.PowerModeChanged += (s, e) => {
                    if (e.Mode == PowerModes.Resume)
                    {
                        if (_uiSyncControl != null && _uiSyncControl.IsHandleCreated)
                        {
                            _uiSyncControl.BeginInvoke(new Action(() => {
                                try
                                {
                                    Unhook();
                                    _hookID = SetHook(_proc);
                                    _kbHookID = SetKeyboardHook(_kbProc);
                                    File.AppendAllText(LogFilePath, string.Format("[{0}] 🌙 系统从睡眠中唤醒，主线程已成功重新激活并锁定底层防跳钩子 (HookID={1})。\n", DateTime.Now.ToString("yyyy-MM-dd HH:mm:ss.fff"), _hookID), Encoding.UTF8);
                                    SaveStatusJson(null, 0, null, false);
                                }
                                catch (Exception ex)
                                {
                                    File.AppendAllText(LogFilePath, string.Format("[{0}] ⚠️ 唤醒重挂钩子异常: {1}\n", DateTime.Now.ToString("yyyy-MM-dd HH:mm:ss.fff"), ex.Message), Encoding.UTF8);
                                }
                            }));
                        }
                    }
                };

                // 创建系统托盘图标
                ContextMenu contextMenu = new ContextMenu();
                _countItem = new MenuItem(string.Format("🛡️ 已拦截异常: {0} 次 (峰值: {1})", _interceptCount, _maxDelta));
                _countItem.Enabled = false;
                contextMenu.MenuItems.Add(_countItem);
                contextMenu.MenuItems.Add("-");

                MenuItem viewDashboardItem = new MenuItem("🌐 打开 Pulse Monitor 运维面板", (s, e) => {
                    try { Process.Start("http://localhost:3600"); } catch { }
                });
                contextMenu.MenuItems.Add(viewDashboardItem);

                MenuItem viewLogItem = new MenuItem("📄 打开审计证据日志", (s, e) => OpenLogFile());
                contextMenu.MenuItems.Add(viewLogItem);

                MenuItem clearLogItem = new MenuItem("🧹 清空审计日志", (s, e) => ClearLogFile());
                contextMenu.MenuItems.Add(clearLogItem);

                contextMenu.MenuItems.Add("-");

                _sideKeyModeItem = new MenuItem("🎙️ 后侧键AI模式 (短按换行列表 / 长按发送)", (s, e) => {
                    _sideKeyMacroEnabled = !_sideKeyMacroEnabled;
                    _sideKeyModeItem.Checked = _sideKeyMacroEnabled;
                    _x1Down = false;
                    _x1LongTriggered = false;
                    if (_sideKeyTimer != null) _sideKeyTimer.Stop();
                });
                _sideKeyModeItem.Checked = _sideKeyMacroEnabled;
                contextMenu.MenuItems.Add(_sideKeyModeItem);

                _autoStartItem = new MenuItem("开机自动启动", ToggleAutoStart);
                _autoStartItem.Checked = IsAutoStartEnabled();
                contextMenu.MenuItems.Add(_autoStartItem);

                contextMenu.MenuItems.Add("退出硬件防抖盾", (s, e) => {
                    Unhook();
                    UpdateStatusOnExit();
                    if (_trayIcon != null)
                    {
                        _trayIcon.Visible = false;
                        _trayIcon.Dispose();
                    }
                    Application.Exit();
                });

                _trayIcon = new NotifyIcon
                {
                    Icon = SystemIcons.Shield,
                    ContextMenu = contextMenu,
                    Text = string.Format("Pulse Monitor - 鼠标硬件防抖盾 (已拦截 {0} 次)", _interceptCount),
                    Visible = true
                };

                _trayIcon.DoubleClick += (s, e) => OpenLogFile();

                // 首次挂钩（在 UI 主线程）
                _hookID = SetHook(_proc);
                _mouseHookErr = Marshal.GetLastWin32Error();
                _kbHookID = SetKeyboardHook(_kbProc);
                _kbHookErr = Marshal.GetLastWin32Error();

                AppendLogHeader();
                SaveStatusJson(null, 0, null, false);

                // 启动 800ms 后执行一次无害自检 (VK_F24)，验证当前桌面、钩子与 SendInput 通路
                System.Windows.Forms.Timer selfTestTimer = new System.Windows.Forms.Timer();
                selfTestTimer.Interval = 800;
                selfTestTimer.Tick += (s, e) => {
                    selfTestTimer.Stop();
                    selfTestTimer.Dispose();
                    RunSelfTest();
                };
                selfTestTimer.Start();

                Application.Run(new ApplicationContext());
                Unhook();
                UpdateStatusOnExit();
            }
        }

        private static void InitStatsFromLog()
        {
            try
            {
                if (File.Exists(LogFilePath))
                {
                    string content = File.ReadAllText(LogFilePath, Encoding.UTF8);
                    // 粗略统计包含 "成功拦截异常滚动" 的条数
                    int count = 0;
                    int idx = 0;
                    while ((idx = content.IndexOf("成功拦截异常滚动", idx)) != -1)
                    {
                        count++;
                        idx += 8;
                    }
                    if (count > 0) _interceptCount = count;

                    // 检索最大 Delta
                    string[] lines = content.Split('\n');
                    foreach (string l in lines)
                    {
                        if (l.Contains("滚动数值 (Delta):"))
                        {
                            string[] parts = l.Split(':');
                            if (parts.Length > 1)
                            {
                                int d;
                                if (int.TryParse(parts[1].Trim(), out d))
                                {
                                    if (Math.Abs(d) > _maxDelta) _maxDelta = Math.Abs(d);
                                }
                            }
                        }
                    }
                }
            }
            catch { }
        }

        private static void AppendLogHeader()
        {
            try
            {
                string header = string.Format(
                    "====================================================\n" +
                    "  Pulse Monitor 鼠标硬件防抖与全息审计探针 (UI主线程守护)\n" +
                    "  启动时间: {0}\n" +
                    "  日志路径: {1}\n" +
                    "  当前HookID: Mouse={2} (err={5}) | Keyboard={6} (err={7}) | Desktop={8}\n" +
                    "  监测规则: 暴冲(|delta|>={3}) 拦截并记录 | 触点反跳(<{4}ms & 连环防抖) 拦截并记录\n" +
                    "  源头识别: 硬件原生物理信号 vs 驱动/软件注入信号\n" +
                    "  常驻保障: 已注册开机启动 + UI主线程休眠唤醒热重连\n" +
                    "====================================================\n\n",
                    DateTime.Now.ToString("yyyy-MM-dd HH:mm:ss.fff"),
                    LogFilePath,
                    _hookID,
                    THRESHOLD_DELTA,
                    CHATTER_TIME_MS,
                    _mouseHookErr,
                    _kbHookID,
                    _kbHookErr,
                    GetCurrentDesktopName()
                );
                File.AppendAllText(LogFilePath, header, Encoding.UTF8);
            }
            catch { }
        }

        private static void SaveStatusJson(string anomalyType, int delta, string targetApp, bool isInjected)
        {
            try
            {
                string nowIso = DateTime.UtcNow.ToString("o");
                string json;
                if (!string.IsNullOrEmpty(anomalyType))
                {
                    json = string.Format(
                        "{{\n" +
                        "  \"isRunning\": true,\n" +
                        "  \"pid\": {0},\n" +
                        "  \"hookId\": {1},\n" +
                        "  \"updatedAt\": \"{2}\",\n" +
                        "  \"interceptCount\": {3},\n" +
                        "  \"maxDelta\": {4},\n" +
                        "  \"lastIntercept\": {{\n" +
                        "    \"time\": \"{5}\",\n" +
                        "    \"anomalyType\": \"{6}\",\n" +
                        "    \"delta\": {7},\n" +
                        "    \"app\": \"{8}\",\n" +
                        "    \"isInjected\": {9}\n" +
                        "  }},\n" +
                        "  \"hardwareModel\": \"雷柏 VT9 MAX 无线鼠标\"\n" +
                        "}}",
                        Process.GetCurrentProcess().Id,
                        _hookID,
                        nowIso,
                        _interceptCount,
                        _maxDelta,
                        DateTime.Now.ToString("yyyy-MM-dd HH:mm:ss.fff"),
                        anomalyType,
                        delta,
                        targetApp ?? "未知",
                        isInjected ? "true" : "false"
                    );
                }
                else
                {
                    json = string.Format(
                        "{{\n" +
                        "  \"isRunning\": true,\n" +
                        "  \"pid\": {0},\n" +
                        "  \"hookId\": {1},\n" +
                        "  \"updatedAt\": \"{2}\",\n" +
                        "  \"interceptCount\": {3},\n" +
                        "  \"maxDelta\": {4},\n" +
                        "  \"lastIntercept\": null,\n" +
                        "  \"hardwareModel\": \"雷柏 VT9 MAX 无线鼠标\"\n" +
                        "}}",
                        Process.GetCurrentProcess().Id,
                        _hookID,
                        nowIso,
                        _interceptCount,
                        _maxDelta
                    );
                }
                File.WriteAllText(StatusFilePath, json, Encoding.UTF8);
            }
            catch { }
        }

        private static void UpdateStatusOnExit()
        {
            try
            {
                string json = string.Format(
                    "{{\n" +
                    "  \"isRunning\": false,\n" +
                    "  \"pid\": null,\n" +
                    "  \"hookId\": null,\n" +
                    "  \"updatedAt\": \"{0}\",\n" +
                    "  \"interceptCount\": {1},\n" +
                    "  \"maxDelta\": {2},\n" +
                    "  \"hardwareModel\": \"雷柏 VT9 MAX 无线鼠标\"\n" +
                    "}}",
                    DateTime.UtcNow.ToString("o"),
                    _interceptCount,
                    _maxDelta
                );
                File.WriteAllText(StatusFilePath, json, Encoding.UTF8);
            }
            catch { }
        }

        private static void OpenLogFile()
        {
            try
            {
                if (!File.Exists(LogFilePath))
                {
                    File.WriteAllText(LogFilePath, "暂无异常日志记录。\n", Encoding.UTF8);
                }
                Process.Start("notepad.exe", LogFilePath);
            }
            catch (Exception ex)
            {
                MessageBox.Show("打开日志失败: " + ex.Message);
            }
        }

        private static void ClearLogFile()
        {
            try
            {
                File.WriteAllText(LogFilePath, string.Format("日志已于 {0} 清空。\n\n", DateTime.Now), Encoding.UTF8);
                _interceptCount = 0;
                _maxDelta = 0;
                UpdateTrayStatus(0);
                SaveStatusJson(null, 0, null, false);
                MessageBox.Show("日志已清空！", "提示", MessageBoxButtons.OK, MessageBoxIcon.Information);
            }
            catch (Exception ex)
            {
                MessageBox.Show("清空失败: " + ex.Message);
            }
        }

        private static void UpdateTrayStatus(int delta)
        {
            if (_countItem != null)
            {
                _countItem.Text = string.Format("🛡️ 已拦截异常: {0} 次 (峰值: {1})", _interceptCount, _maxDelta);
            }
            if (_trayIcon != null)
            {
                _trayIcon.Text = string.Format("Pulse Monitor - 鼠标硬件防抖盾 (已拦截 {0} 次)", _interceptCount);
            }
        }

        private static IntPtr SetHook(LowLevelMouseProc proc)
        {
            using (Process curProcess = Process.GetCurrentProcess())
            using (ProcessModule curModule = curProcess.MainModule)
            {
                return SetWindowsHookEx(WH_MOUSE_LL, proc, GetModuleHandle(curModule.ModuleName), 0);
            }
        }

        private static IntPtr SetKeyboardHook(LowLevelKeyboardProc proc)
        {
            using (Process curProcess = Process.GetCurrentProcess())
            using (ProcessModule curModule = curProcess.MainModule)
            {
                return SetWindowsHookEx(WH_KEYBOARD_LL, proc, GetModuleHandle(curModule.ModuleName), 0);
            }
        }

        private static void Unhook()
        {
            if (_hookID != IntPtr.Zero)
            {
                UnhookWindowsHookEx(_hookID);
                _hookID = IntPtr.Zero;
            }
            if (_kbHookID != IntPtr.Zero)
            {
                UnhookWindowsHookEx(_kbHookID);
                _kbHookID = IntPtr.Zero;
            }
        }

        private delegate IntPtr LowLevelMouseProc(int nCode, IntPtr wParam, IntPtr lParam);
        private delegate IntPtr LowLevelKeyboardProc(int nCode, IntPtr wParam, IntPtr lParam);

        private static IntPtr KeyboardHookCallback(int nCode, IntPtr wParam, IntPtr lParam)
        {
            if (nCode >= 0)
            {
                int vkCode = Marshal.ReadInt32(lParam);
                bool isDown = (wParam == (IntPtr)WM_KEYDOWN || wParam == (IntPtr)WM_SYSKEYDOWN);
                bool isUp = (wParam == (IntPtr)WM_KEYUP || wParam == (IntPtr)WM_SYSKEYUP);

                if (vkCode == VK_F24)
                {
                    if (isDown) _selfTestF24Hits++;
                    return (IntPtr)1;
                }

                if (_sideKeyMacroEnabled && (vkCode == VK_F7 || vkCode == VK_BROWSER_BACK))
                {
                    if (isDown)
                    {
                        if (!_x1Down)
                        {
                            _x1Down = true;
                            _x1LongTriggered = false;
                            ThreadPool.QueueUserWorkItem(state => {
                                try { File.AppendAllText(LogFilePath, string.Format("[{0}] ⌨️ 捕获到侧键触发键 vk=0x{1:X} DOWN\n", DateTime.Now.ToString("HH:mm:ss.fff"), vkCode), Encoding.UTF8); } catch { }
                            });
                            if (_uiSyncControl != null && _uiSyncControl.IsHandleCreated)
                            {
                                _uiSyncControl.BeginInvoke(new Action(() => {
                                    if (_x1Down && !_x1LongTriggered && _sideKeyTimer != null)
                                    {
                                        _sideKeyTimer.Stop();
                                        _sideKeyTimer.Start();
                                    }
                                }));
                            }
                        }
                        return (IntPtr)1;
                    }
                    else if (isUp)
                    {
                        bool wasDown = _x1Down;
                        bool alreadyLong = _x1LongTriggered;
                        _x1Down = false;
                        if (_uiSyncControl != null && _uiSyncControl.IsHandleCreated)
                        {
                            _uiSyncControl.BeginInvoke(new Action(() => {
                                if (_sideKeyTimer != null) _sideKeyTimer.Stop();
                                if (wasDown && !alreadyLong)
                                {
                                    SendShiftEnterListItem();
                                }
                            }));
                        }
                        return (IntPtr)1;
                    }
                }
            }
            return CallNextHookEx(_kbHookID, nCode, wParam, lParam);
        }

        private static IntPtr HookCallback(int nCode, IntPtr wParam, IntPtr lParam)
        {
            if (nCode >= 0 && _sideKeyMacroEnabled && (wParam == (IntPtr)WM_XBUTTONDOWN || wParam == (IntPtr)WM_XBUTTONUP))
            {
                MSLLHOOKSTRUCT xStruct = (MSLLHOOKSTRUCT)Marshal.PtrToStructure(lParam, typeof(MSLLHOOKSTRUCT));
                int xButton = (int)((xStruct.mouseData >> 16) & 0xffff);
                bool isInjected = (xStruct.flags & 1) != 0;
                bool isDown = (wParam == (IntPtr)WM_XBUTTONDOWN);

                ThreadPool.QueueUserWorkItem(state => {
                    try
                    {
                        File.AppendAllText(LogFilePath, string.Format("[{0}] 🖱️ 侧键事件: {1} xButton={2} injected={3}\n", DateTime.Now.ToString("HH:mm:ss.fff"), isDown ? "DOWN" : "UP", xButton, isInjected), Encoding.UTF8);
                    }
                    catch { }
                });

                if (xButton == XBUTTON1)
                {
                    if (isDown)
                    {
                        if (!_x1Down)
                        {
                            _x1Down = true;
                            _x1LongTriggered = false;
                            if (_uiSyncControl != null && _uiSyncControl.IsHandleCreated)
                            {
                                _uiSyncControl.BeginInvoke(new Action(() => {
                                    if (_x1Down && !_x1LongTriggered && _sideKeyTimer != null)
                                    {
                                        _sideKeyTimer.Stop();
                                        _sideKeyTimer.Start();
                                    }
                                }));
                            }
                        }
                        return (IntPtr)1;
                    }
                    else
                    {
                        bool wasDown = _x1Down;
                        bool alreadyLong = _x1LongTriggered;
                        _x1Down = false;
                        if (_uiSyncControl != null && _uiSyncControl.IsHandleCreated)
                        {
                            _uiSyncControl.BeginInvoke(new Action(() => {
                                if (_sideKeyTimer != null) _sideKeyTimer.Stop();
                                if (wasDown && !alreadyLong)
                                {
                                    SendShiftEnterListItem();
                                }
                            }));
                        }
                        return (IntPtr)1;
                    }
                }
            }

            if (nCode >= 0 && wParam == (IntPtr)WM_MOUSEWHEEL)
            {
                MSLLHOOKSTRUCT hookStruct = (MSLLHOOKSTRUCT)Marshal.PtrToStructure(lParam, typeof(MSLLHOOKSTRUCT));
                short delta = (short)((hookStruct.mouseData >> 16) & 0xffff);
                uint currentTime = hookStruct.time;
                bool isInjected = (hookStruct.flags & 1) != 0; // LLMHF_INJECTED: 1=软件注入, 0=物理硬件

                bool shouldBlock = false;
                string blockReason = null;
                string anomalyType = null;

                // 诊断 1: 极端暴冲脉冲 (|delta| >= 400，排除 120/240 正常生理值)
                if (Math.Abs((int)delta) >= THRESHOLD_DELTA)
                {
                    shouldBlock = true;
                    anomalyType = "极端数值暴冲";
                    blockReason = string.Format(
                        "单次滚轮汇报数值达到了 {0} (正常物理单格仅为 ±120)。这是硬件触点虚接/爆震或无线封包重发堆叠引起的非人生理数值。",
                        delta
                    );
                }
                // 诊断 2: 机械微动触点反跳 (Chatter / 连滚或首格逆向跳动)
                else if (_consecutiveSameDir >= 1 && ((_lastDelta > 0 && delta < 0) || (_lastDelta < 0 && delta > 0)))
                {
                    uint diffTime = currentTime >= _lastTime ? (currentTime - _lastTime) : 0;
                    uint diffFromBlocked = (_lastBlockedTime > 0 && currentTime >= _lastBlockedTime) ? (currentTime - _lastBlockedTime) : uint.MaxValue;

                    if (diffTime < CHATTER_TIME_MS || diffFromBlocked < CHATTER_TIME_MS)
                    {
                        shouldBlock = true;
                        anomalyType = "机械触点反跳(Chatter)";
                        blockReason = string.Format(
                            "连续向同一方向滚动时，在 {0}ms 的物理极短时间内突变反向跳跃 {1}（前序间隔: {2}ms，连环抖动: {3}）。这是典型的机械编码器簧片微观抖动反弹。",
                            Math.Min(diffTime, diffFromBlocked), delta, diffTime, diffFromBlocked == uint.MaxValue ? "首发" : diffFromBlocked + "ms"
                        );
                    }
                }

                // 状态机更新
                if (!shouldBlock)
                {
                    _lastBlockedTime = 0; // 正常物理滚动，重置连环抖动基准
                    if ((_lastDelta > 0 && delta > 0) || (_lastDelta < 0 && delta < 0))
                    {
                        _consecutiveSameDir++;
                    }
                    else
                    {
                        _consecutiveSameDir = 1;
                    }
                    _lastDelta = delta;
                    _lastTime = currentTime;
                }
                else
                {
                    // 记录拦截时间戳，封堵余震二次反跳
                    _lastBlockedTime = currentTime;

                    // 执行拦截与全息日志审计
                    _interceptCount++;
                    if (Math.Abs((int)delta) > _maxDelta) _maxDelta = Math.Abs((int)delta);

                    UpdateTrayStatus(delta);

                    // 异步分发日志落盘与前台探测，确保 HookCallback 微秒级返回，彻底杜绝 LowLevelHooksTimeout 丢包
                    int currentDelta = delta;
                    string currentAnomaly = anomalyType;
                    string currentReason = blockReason;
                    int ptX = hookStruct.pt.x;
                    int ptY = hookStruct.pt.y;
                    bool currentInjected = isInjected;

                    ThreadPool.QueueUserWorkItem(state => {
                        try
                        {
                            string processName = "未知";
                            string windowTitle = "未知";
                            try
                            {
                                IntPtr hWnd = GetForegroundWindow();
                                if (hWnd != IntPtr.Zero)
                                {
                                    uint pid;
                                    GetWindowThreadProcessId(hWnd, out pid);
                                    Process p = Process.GetProcessById((int)pid);
                                    processName = p.ProcessName;
                                    StringBuilder sb = new StringBuilder(256);
                                    if (GetWindowText(hWnd, sb, sb.Capacity) > 0)
                                    {
                                        windowTitle = sb.ToString();
                                    }
                                    else
                                    {
                                        windowTitle = p.MainWindowTitle;
                                    }
                                }
                            }
                            catch { }

                            string logEntry = string.Format(
                                "[{0}] 🛡️ 成功拦截异常滚动！\n" +
                                "  ├─ 异常类型: {1}\n" +
                                "  ├─ 滚动数值 (Delta): {2}\n" +
                                "  ├─ 信号来源: {3}\n" +
                                "  ├─ 目标应用: {4}.exe ({5})\n" +
                                "  ├─ 光标坐标: X={6}, Y={7}\n" +
                                "  └─ 根本原因审计: {8}\n\n",
                                DateTime.Now.ToString("yyyy-MM-dd HH:mm:ss.fff"),
                                currentAnomaly,
                                currentDelta,
                                currentInjected ? "【软件/驱动虚拟注入】(通过 API 伪造)" : "【物理硬件原生信号】(来自鼠标硬件/接收器)",
                                processName,
                                string.IsNullOrEmpty(windowTitle) ? "无标题窗口" : windowTitle,
                                ptX,
                                ptY,
                                currentReason
                            );

                            File.AppendAllText(LogFilePath, logEntry, Encoding.UTF8);
                            SaveStatusJson(currentAnomaly, currentDelta, processName, currentInjected);
                        }
                        catch { }
                    });

                    // 返回 1 吞掉该消息，不通知 Windows 和前台软件
                    return (IntPtr)1;
                }
            }
            return CallNextHookEx(_hookID, nCode, wParam, lParam);
        }

        private static bool IsAutoStartEnabled()
        {
            try
            {
                using (RegistryKey key = Registry.CurrentUser.OpenSubKey(RUN_KEY, false))
                {
                    if (key != null)
                    {
                        object val = key.GetValue(APP_NAME);
                        return val != null;
                    }
                }
            }
            catch { }
            return false;
        }

        private static void ToggleAutoStart(object sender, EventArgs e)
        {
            try
            {
                bool current = IsAutoStartEnabled();
                using (RegistryKey key = Registry.CurrentUser.OpenSubKey(RUN_KEY, true))
                {
                    if (key != null)
                    {
                        if (current)
                        {
                            key.DeleteValue(APP_NAME, false);
                            if (_autoStartItem != null) _autoStartItem.Checked = false;
                        }
                        else
                        {
                            string exePath = Assembly.GetExecutingAssembly().Location;
                            key.SetValue(APP_NAME, "\"" + exePath + "\"");
                            if (_autoStartItem != null) _autoStartItem.Checked = true;
                        }
                    }
                }
            }
            catch (Exception ex)
            {
                MessageBox.Show("设置开机启动失败: " + ex.Message);
            }
        }

        private static void EnsureAutoStartRegistered()
        {
            try
            {
                using (RegistryKey key = Registry.CurrentUser.OpenSubKey(RUN_KEY, true))
                {
                    if (key != null)
                    {
                        string exePath = Assembly.GetExecutingAssembly().Location;
                        key.SetValue(APP_NAME, "\"" + exePath + "\"");
                    }
                }
            }
            catch { }
        }

        [StructLayout(LayoutKind.Sequential)]
        private struct POINT
        {
            public int x;
            public int y;
        }

        [StructLayout(LayoutKind.Sequential)]
        private struct MSLLHOOKSTRUCT
        {
            public POINT pt;
            public uint mouseData;
            public uint flags;
            public uint time;
            public IntPtr dwExtraInfo;
        }

        [DllImport("user32.dll", CharSet = CharSet.Auto, SetLastError = true)]
        private static extern IntPtr SetWindowsHookEx(int idHook, LowLevelMouseProc lpfn, IntPtr hMod, uint dwThreadId);

        [DllImport("user32.dll", CharSet = CharSet.Auto, SetLastError = true)]
        private static extern IntPtr SetWindowsHookEx(int idHook, LowLevelKeyboardProc lpfn, IntPtr hMod, uint dwThreadId);

        [DllImport("user32.dll", CharSet = CharSet.Auto, SetLastError = true)]
        [return: MarshalAs(UnmanagedType.Bool)]
        private static extern bool UnhookWindowsHookEx(IntPtr hhk);

        [DllImport("user32.dll", CharSet = CharSet.Auto, SetLastError = true)]
        private static extern IntPtr CallNextHookEx(IntPtr hhk, int nCode, IntPtr wParam, IntPtr lParam);

        [DllImport("kernel32.dll", CharSet = CharSet.Auto, SetLastError = true)]
        private static extern IntPtr GetModuleHandle(string lpModuleName);

        [DllImport("user32.dll")]
        private static extern IntPtr GetForegroundWindow();

        [DllImport("user32.dll", SetLastError = true)]
        private static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint lpdwProcessId);

        [DllImport("user32.dll", SetLastError = true, CharSet = CharSet.Auto)]
        private static extern int GetWindowText(IntPtr hWnd, StringBuilder lpString, int nMaxCount);

        private const int INPUT_KEYBOARD = 1;
        private const uint KEYEVENTF_KEYUP = 0x0002;
        private const uint KEYEVENTF_UNICODE = 0x0004;
        private const ushort VK_RETURN = 0x0D;
        private const ushort VK_LSHIFT = 0xA0;

        [StructLayout(LayoutKind.Sequential)]
        private struct MOUSEINPUT
        {
            public int dx;
            public int dy;
            public uint mouseData;
            public uint dwFlags;
            public uint time;
            public IntPtr dwExtraInfo;
        }

        [StructLayout(LayoutKind.Sequential)]
        private struct KEYBDINPUT
        {
            public ushort wVk;
            public ushort wScan;
            public uint dwFlags;
            public uint time;
            public IntPtr dwExtraInfo;
        }

        [StructLayout(LayoutKind.Sequential)]
        private struct HARDWAREINPUT
        {
            public uint uMsg;
            public ushort wParamL;
            public ushort wParamH;
        }

        [StructLayout(LayoutKind.Explicit)]
        private struct INPUTUNION
        {
            [FieldOffset(0)] public MOUSEINPUT mi;
            [FieldOffset(0)] public KEYBDINPUT ki;
            [FieldOffset(0)] public HARDWAREINPUT hi;
        }

        [StructLayout(LayoutKind.Sequential)]
        private struct INPUT
        {
            public int type;
            public INPUTUNION U;
        }

        [DllImport("kernel32.dll")]
        private static extern uint GetCurrentThreadId();

        [DllImport("user32.dll", SetLastError = true)]
        private static extern IntPtr GetThreadDesktop(uint dwThreadId);

        [DllImport("user32.dll", SetLastError = true, CharSet = CharSet.Auto)]
        private static extern bool GetUserObjectInformation(IntPtr hObj, int nIndex, byte[] pvInfo, uint nLength, out uint lpnLengthNeeded);

        private static string GetCurrentDesktopName()
        {
            try
            {
                IntPtr hDesk = GetThreadDesktop(GetCurrentThreadId());
                if (hDesk == IntPtr.Zero) return "NULL";
                uint needed = 0;
                GetUserObjectInformation(hDesk, 2, null, 0, out needed);
                byte[] buf = new byte[needed];
                if (GetUserObjectInformation(hDesk, 2, buf, needed, out needed))
                {
                    return Encoding.Unicode.GetString(buf).TrimEnd('\0');
                }
            }
            catch { }
            return "Unknown";
        }

        private static void RunSelfTest()
        {
            try
            {
                _selfTestF24Hits = 0;
                INPUT[] inputs = new INPUT[]
                {
                    MakeKeyInput((ushort)VK_F24, false),
                    MakeKeyInput((ushort)VK_F24, true)
                };
                uint sent = SendInput((uint)inputs.Length, inputs, Marshal.SizeOf(typeof(INPUT)));
                int err = Marshal.GetLastWin32Error();

                System.Windows.Forms.Timer checkTimer = new System.Windows.Forms.Timer();
                checkTimer.Interval = 200;
                checkTimer.Tick += (s, e) => {
                    checkTimer.Stop();
                    checkTimer.Dispose();
                    try
                    {
                        File.AppendAllText(LogFilePath, string.Format(
                            "[{0}] 🧪 启动自检: Desktop={1} | hMouse={2}(err={3}) | hKb={4}(err={5}) | SendInput(F24)={6}(err={7}) | KbHookCaughtF24={8}\n",
                            DateTime.Now.ToString("HH:mm:ss.fff"),
                            GetCurrentDesktopName(),
                            _hookID, _mouseHookErr,
                            _kbHookID, _kbHookErr,
                            sent, err,
                            _selfTestF24Hits
                        ), Encoding.UTF8);
                    }
                    catch { }
                };
                checkTimer.Start();
            }
            catch (Exception ex)
            {
                try { File.AppendAllText(LogFilePath, "[SELF-TEST ERR] " + ex.Message + "\n", Encoding.UTF8); } catch { }
            }
        }

        [DllImport("user32.dll", SetLastError = true)]
        private static extern uint SendInput(uint nInputs, INPUT[] pInputs, int cbSize);

        [DllImport("user32.dll")]
        private static extern uint MapVirtualKey(uint uCode, uint uMapType);

        private static INPUT MakeKeyInput(ushort vk, bool keyUp)
        {
            INPUT input = new INPUT();
            input.type = INPUT_KEYBOARD;
            input.U.ki = new KEYBDINPUT
            {
                wVk = vk,
                wScan = (ushort)MapVirtualKey(vk, 0),
                dwFlags = keyUp ? KEYEVENTF_KEYUP : 0,
                time = 0,
                dwExtraInfo = IntPtr.Zero
            };
            return input;
        }

        private static INPUT MakeUnicodeInput(char ch, bool keyUp)
        {
            INPUT input = new INPUT();
            input.type = INPUT_KEYBOARD;
            input.U.ki = new KEYBDINPUT
            {
                wVk = 0,
                wScan = (ushort)ch,
                dwFlags = KEYEVENTF_UNICODE | (keyUp ? KEYEVENTF_KEYUP : 0),
                time = 0,
                dwExtraInfo = IntPtr.Zero
            };
            return input;
        }

        private static void SendEnterKey()
        {
            INPUT[] inputs = new INPUT[]
            {
                MakeKeyInput(VK_RETURN, false),
                MakeKeyInput(VK_RETURN, true)
            };
            uint sent = SendInput((uint)inputs.Length, inputs, Marshal.SizeOf(typeof(INPUT)));
            int err = Marshal.GetLastWin32Error();
            ThreadPool.QueueUserWorkItem(state => {
                try { File.AppendAllText(LogFilePath, string.Format("[{0}] 📤 长按发送 Enter: sent={1}, err={2}\n", DateTime.Now.ToString("HH:mm:ss.fff"), sent, err), Encoding.UTF8); } catch { }
            });
        }

        private static void SendShiftEnterListItem()
        {
            INPUT[] shiftEnter = new INPUT[]
            {
                MakeKeyInput(VK_LSHIFT, false),
                MakeKeyInput(VK_RETURN, false),
                MakeKeyInput(VK_RETURN, true),
                MakeKeyInput(VK_LSHIFT, true)
            };
            uint sent1 = SendInput((uint)shiftEnter.Length, shiftEnter, Marshal.SizeOf(typeof(INPUT)));
            int err1 = Marshal.GetLastWin32Error();

            // 略作延迟以确保浏览器/编辑器先完成换行，再用 Unicode 注入半角 "- " 避免中文输入法拦截
            System.Windows.Forms.Timer delayTimer = new System.Windows.Forms.Timer();
            delayTimer.Interval = 25;
            delayTimer.Tick += (s, e) => {
                delayTimer.Stop();
                delayTimer.Dispose();
                INPUT[] listPrefix = new INPUT[]
                {
                    MakeUnicodeInput('-', false),
                    MakeUnicodeInput('-', true),
                    MakeUnicodeInput(' ', false),
                    MakeUnicodeInput(' ', true)
                };
                uint sent2 = SendInput((uint)listPrefix.Length, listPrefix, Marshal.SizeOf(typeof(INPUT)));
                int err2 = Marshal.GetLastWin32Error();
                ThreadPool.QueueUserWorkItem(state => {
                    try { File.AppendAllText(LogFilePath, string.Format("[{0}] 📤 短按发送 Shift+Enter+'- ': sent1={1}(err={2}), sent2={3}(err={4})\n", DateTime.Now.ToString("HH:mm:ss.fff"), sent1, err1, sent2, err2), Encoding.UTF8); } catch { }
                });
            };
            delayTimer.Start();
        }
    }
}
