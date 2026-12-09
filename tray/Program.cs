using System;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.IO;
using System.Net;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Windows.Forms;

namespace PulseMonitorTray
{
    static class Program
    {
        private static Mutex singleInstanceMutex;

        [DllImport("user32.dll", SetLastError = true)]
        private static extern bool SetProcessDpiAwarenessContext(IntPtr dpiContext);

        [DllImport("user32.dll")]
        private static extern bool SetProcessDPIAware();

        public static void SafeAppendLog(string path, string text)
        {
            try
            {
                FileInfo fi = new FileInfo(path);
                if (fi.Exists && fi.Length > 256 * 1024) // 256 KB cap
                {
                    string oldContent = File.ReadAllText(path);
                    if (oldContent.Length > 50 * 1024)
                    {
                        oldContent = oldContent.Substring(oldContent.Length - 50 * 1024);
                    }
                    File.WriteAllText(path, string.Format("[{0}] --- [Log rotated, kept last 50KB] ---\n{1}", DateTime.Now, oldContent));
                }
                File.AppendAllText(path, text);
            }
            catch { }
        }

        [STAThread]
        static void Main()
        {
            // Enable crisp Per-Monitor V2 High-DPI awareness on Windows 10/11 (eliminate 2K scaling blur)
            try
            {
                // -4 = DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2
                if (!SetProcessDpiAwarenessContext((IntPtr)(-4)))
                {
                    if (!SetProcessDpiAwarenessContext((IntPtr)(-3)))
                    {
                        SetProcessDPIAware();
                    }
                }
            }
            catch
            {
                try { SetProcessDPIAware(); } catch { }
            }

            AppDomain.CurrentDomain.UnhandledException += (s, e) =>
            {
                try
                {
                    string errFile = Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "tray-crash.log");
                    File.AppendAllText(errFile, string.Format("[{0}] Unhandled: {1}\n", DateTime.Now, e.ExceptionObject));
                }
                catch { }
            };
            Application.ThreadException += (s, e) =>
            {
                try
                {
                    string errFile = Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "tray-crash.log");
                    File.AppendAllText(errFile, string.Format("[{0}] ThreadException: {1}\n", DateTime.Now, e.Exception));
                }
                catch { }
            };

            string debugLog = Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "tray-debug.log");
            SafeAppendLog(debugLog, string.Format("[{0}] PulseTray starting...\n", DateTime.Now));

            bool hasHandle = false;
            try
            {
                singleInstanceMutex = new Mutex(false, "PulseMonitor_Tray_SingleInstance_Mutex_3600_v2");
                try
                {
                    hasHandle = singleInstanceMutex.WaitOne(200, false);
                }
                catch (AbandonedMutexException)
                {
                    hasHandle = true;
                }
            }
            catch (Exception ex)
            {
                SafeAppendLog(debugLog, string.Format("[{0}] Mutex exception: {1}\n", DateTime.Now, ex.Message));
                hasHandle = true;
            }

            if (!hasHandle)
            {
                SafeAppendLog(debugLog, string.Format("[{0}] Another instance detected, opening web and exiting.\n", DateTime.Now));
                try
                {
                    Process.Start(new ProcessStartInfo("http://localhost:3600") { UseShellExecute = true });
                }
                catch { }
                return;
            }

            SafeAppendLog(debugLog, string.Format("[{0}] Mutex acquired, running TrayAppContext...\n", DateTime.Now));

            Application.EnableVisualStyles();
            Application.SetCompatibleTextRenderingDefault(false);

            try
            {
                SafeAppendLog(debugLog, string.Format("[{0}] Initializing TrayAppContext...\n", DateTime.Now));
                TrayAppContext context = new TrayAppContext();
                SafeAppendLog(debugLog, string.Format("[{0}] Entering Application.Run...\n", DateTime.Now));
                Application.Run(context);
                SafeAppendLog(debugLog, string.Format("[{0}] Exited Application.Run!\n", DateTime.Now));
            }
            catch (Exception ex)
            {
                SafeAppendLog(debugLog, string.Format("[{0}] Application.Run exception: {1}\n{2}\n", DateTime.Now, ex.Message, ex.StackTrace));
            }
            finally
            {
                SafeAppendLog(debugLog, string.Format("[{0}] Releasing mutex in finally...\n", DateTime.Now));
                if (singleInstanceMutex != null && hasHandle)
                {
                    try
                    {
                        singleInstanceMutex.ReleaseMutex();
                        singleInstanceMutex.Dispose();
                    }
                    catch { }
                }
            }
        }
    }

    public class DarkColorTable : ProfessionalColorTable
    {
        public override Color ToolStripDropDownBackground { get { return Color.FromArgb(24, 24, 28); } }
        public override Color MenuBorder { get { return Color.FromArgb(48, 54, 66); } }
        public override Color MenuItemBorder { get { return Color.FromArgb(60, 68, 84); } }
        public override Color MenuItemSelected { get { return Color.FromArgb(42, 48, 62); } }
        public override Color MenuItemSelectedGradientBegin { get { return Color.FromArgb(42, 48, 62); } }
        public override Color MenuItemSelectedGradientEnd { get { return Color.FromArgb(42, 48, 62); } }
        public override Color MenuStripGradientBegin { get { return Color.FromArgb(24, 24, 28); } }
        public override Color MenuStripGradientEnd { get { return Color.FromArgb(24, 24, 28); } }
        public override Color MenuItemPressedGradientBegin { get { return Color.FromArgb(32, 36, 46); } }
        public override Color MenuItemPressedGradientEnd { get { return Color.FromArgb(32, 36, 46); } }
        public override Color ImageMarginGradientBegin { get { return Color.FromArgb(24, 24, 28); } }
        public override Color ImageMarginGradientMiddle { get { return Color.FromArgb(24, 24, 28); } }
        public override Color ImageMarginGradientEnd { get { return Color.FromArgb(24, 24, 28); } }
        public override Color SeparatorDark { get { return Color.FromArgb(48, 54, 66); } }
        public override Color SeparatorLight { get { return Color.FromArgb(32, 36, 44); } }
        public override Color CheckBackground { get { return Color.FromArgb(30, 41, 59); } }
        public override Color CheckSelectedBackground { get { return Color.FromArgb(40, 53, 76); } }
        public override Color CheckPressedBackground { get { return Color.FromArgb(20, 30, 45); } }
    }

    public class DarkMenuRenderer : ToolStripProfessionalRenderer
    {
        public DarkMenuRenderer() : base(new DarkColorTable())
        {
            this.RoundedEdges = true;
        }

        protected override void OnRenderToolStripBorder(ToolStripRenderEventArgs e)
        {
            using (Pen borderPen = new Pen(Color.FromArgb(52, 58, 72), 1))
            {
                Rectangle r = new Rectangle(0, 0, e.ToolStrip.Width - 1, e.ToolStrip.Height - 1);
                e.Graphics.DrawRectangle(borderPen, r);
            }
        }

        protected override void OnRenderMenuItemBackground(ToolStripItemRenderEventArgs e)
        {
            if (e.Item.Selected && e.Item.Enabled)
            {
                Rectangle r = new Rectangle(3, 1, e.Item.Width - 6, e.Item.Height - 2);
                using (GraphicsPath path = GetRoundedRect(r, 4))
                using (SolidBrush brush = new SolidBrush(Color.FromArgb(44, 50, 64)))
                using (Pen pen = new Pen(Color.FromArgb(64, 74, 94), 1))
                {
                    e.Graphics.SmoothingMode = SmoothingMode.AntiAlias;
                    e.Graphics.FillPath(brush, path);
                    e.Graphics.DrawPath(pen, path);
                }
            }
        }

        protected override void OnRenderSeparator(ToolStripSeparatorRenderEventArgs e)
        {
            int y = e.Item.Height / 2;
            using (Pen linePen = new Pen(Color.FromArgb(44, 50, 64), 1))
            {
                e.Graphics.DrawLine(linePen, 8, y, e.Item.Width - 8, y);
            }
        }

        protected override void OnRenderItemText(ToolStripItemTextRenderEventArgs e)
        {
            Color textColor;
            if (!e.Item.Enabled)
            {
                if (e.Text.Contains("Pulse Monitor"))
                {
                    textColor = Color.FromArgb(165, 180, 252); // Soft Indigo title
                }
                else
                {
                    textColor = Color.FromArgb(148, 163, 184); // Muted slate
                }
            }
            else if (e.Item.Selected)
            {
                textColor = Color.FromArgb(255, 255, 255);
            }
            else
            {
                textColor = Color.FromArgb(226, 232, 240);
            }

            TextFormatFlags flags = TextFormatFlags.Left | TextFormatFlags.VerticalCenter | TextFormatFlags.NoPrefix;
            Rectangle textRect = e.TextRectangle;
            textRect.Offset(2, 0);
            TextRenderer.DrawText(e.Graphics, e.Text, e.TextFont, textRect, textColor, flags);
        }

        protected override void OnRenderItemCheck(ToolStripItemImageRenderEventArgs e)
        {
            Rectangle r = new Rectangle(e.ImageRectangle.X + 1, e.ImageRectangle.Y + 1, e.ImageRectangle.Width - 2, e.ImageRectangle.Height - 2);
            using (GraphicsPath path = GetRoundedRect(r, 3))
            using (SolidBrush bg = new SolidBrush(Color.FromArgb(79, 70, 229)))
            using (Pen checkPen = new Pen(Color.White, 1.8f))
            {
                e.Graphics.SmoothingMode = SmoothingMode.AntiAlias;
                e.Graphics.FillPath(bg, path);

                PointF p1 = new PointF(r.Left + 3, r.Top + r.Height * 0.48f);
                PointF p2 = new PointF(r.Left + r.Width * 0.40f, r.Bottom - 3.5f);
                PointF p3 = new PointF(r.Right - 3, r.Top + 3.5f);
                e.Graphics.DrawLines(checkPen, new PointF[] { p1, p2, p3 });
            }
        }

        private static GraphicsPath GetRoundedRect(Rectangle bounds, int radius)
        {
            GraphicsPath path = new GraphicsPath();
            int diameter = radius * 2;
            Size size = new Size(diameter, diameter);
            Rectangle arc = new Rectangle(bounds.Location, size);

            path.AddArc(arc, 180, 90);
            arc.X = bounds.Right - diameter;
            path.AddArc(arc, 270, 90);
            arc.Y = bounds.Bottom - diameter;
            path.AddArc(arc, 0, 90);
            arc.X = bounds.Left;
            path.AddArc(arc, 90, 90);
            path.CloseFigure();
            return path;
        }
    }

    public class WindowPreset
    {
        public int Width { get; set; }
        public int Height { get; set; }
        public int Top { get; set; }
        public double WidthRatio { get; set; }
        public double TopRatio { get; set; }
    }

    public class HotkeyReceiver : NativeWindow, IDisposable
    {
        private const int WM_HOTKEY = 0x0312;
        public event Action HotkeyCenterTriggered;
        public event Action HotkeySaveTriggered;

        public const int HOTKEY_ID_WIN_ALT_C = 9001;
        public const int HOTKEY_ID_CTRL_ALT_C = 9002;
        public const int HOTKEY_ID_WIN_ALT_S = 9003;
        public const int HOTKEY_ID_CTRL_ALT_S = 9004;

        private const uint MOD_ALT = 0x0001;
        private const uint MOD_CONTROL = 0x0002;
        private const uint MOD_WIN = 0x0008;
        private const uint MOD_NOREPEAT = 0x4000;

        private const uint VK_C = 0x43;
        private const uint VK_S = 0x53;

        [DllImport("user32.dll", SetLastError = true)]
        private static extern bool RegisterHotKey(IntPtr hWnd, int id, uint fsModifiers, uint vk);

        [DllImport("user32.dll", SetLastError = true)]
        private static extern bool UnregisterHotKey(IntPtr hWnd, int id);

        public HotkeyReceiver()
        {
            CreateParams cp = new CreateParams();
            cp.Caption = "PulseMonitor_HotkeyReceiver_Window";
            CreateHandle(cp);

            // Win + Alt + C
            RegisterHotKey(this.Handle, HOTKEY_ID_WIN_ALT_C, MOD_WIN | MOD_ALT | MOD_NOREPEAT, VK_C);
            // Ctrl + Alt + C (dual chord fallback/convenience)
            RegisterHotKey(this.Handle, HOTKEY_ID_CTRL_ALT_C, MOD_CONTROL | MOD_ALT | MOD_NOREPEAT, VK_C);

            // Win + Alt + S (save preset)
            RegisterHotKey(this.Handle, HOTKEY_ID_WIN_ALT_S, MOD_WIN | MOD_ALT | MOD_NOREPEAT, VK_S);
            // Ctrl + Alt + S (dual chord fallback/convenience)
            RegisterHotKey(this.Handle, HOTKEY_ID_CTRL_ALT_S, MOD_CONTROL | MOD_ALT | MOD_NOREPEAT, VK_S);
        }

        protected override void WndProc(ref Message m)
        {
            if (m.Msg == WM_HOTKEY)
            {
                int id = m.WParam.ToInt32();
                if (id == HOTKEY_ID_WIN_ALT_C || id == HOTKEY_ID_CTRL_ALT_C)
                {
                    if (HotkeyCenterTriggered != null) HotkeyCenterTriggered();
                }
                else if (id == HOTKEY_ID_WIN_ALT_S || id == HOTKEY_ID_CTRL_ALT_S)
                {
                    if (HotkeySaveTriggered != null) HotkeySaveTriggered();
                }
            }
            base.WndProc(ref m);
        }

        public void Dispose()
        {
            try
            {
                UnregisterHotKey(this.Handle, HOTKEY_ID_WIN_ALT_C);
                UnregisterHotKey(this.Handle, HOTKEY_ID_CTRL_ALT_C);
                UnregisterHotKey(this.Handle, HOTKEY_ID_WIN_ALT_S);
                UnregisterHotKey(this.Handle, HOTKEY_ID_CTRL_ALT_S);
                DestroyHandle();
            }
            catch { }
        }
    }

    public class TrayAppContext : ApplicationContext
    {
        [StructLayout(LayoutKind.Sequential)]
        public struct RECT
        {
            public int Left;
            public int Top;
            public int Right;
            public int Bottom;
        }

        [DllImport("user32.dll")]
        private static extern IntPtr GetForegroundWindow();

        [DllImport("user32.dll")]
        private static extern bool SetForegroundWindow(IntPtr hWnd);

        [DllImport("user32.dll")]
        private static extern IntPtr GetDesktopWindow();

        [DllImport("user32.dll")]
        private static extern IntPtr GetShellWindow();

        [DllImport("user32.dll")]
        private static extern bool IsWindow(IntPtr hWnd);

        [DllImport("user32.dll")]
        private static extern bool IsWindowVisible(IntPtr hWnd);

        [DllImport("user32.dll", CharSet = CharSet.Auto)]
        private static extern int GetWindowTextLength(IntPtr hWnd);

        [DllImport("user32.dll", EntryPoint = "GetWindowLong")]
        private static extern int GetWindowLong32(IntPtr hWnd, int nIndex);

        [DllImport("user32.dll", EntryPoint = "GetWindowLongPtr")]
        private static extern IntPtr GetWindowLongPtr64(IntPtr hWnd, int nIndex);

        private static long GetWindowLongAny(IntPtr hWnd, int nIndex)
        {
            return IntPtr.Size == 8 ? GetWindowLongPtr64(hWnd, nIndex).ToInt64() : GetWindowLong32(hWnd, nIndex);
        }

        [DllImport("user32.dll")]
        private static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint lpdwProcessId);

        [DllImport("user32.dll")]
        private static extern IntPtr GetTopWindow(IntPtr hWnd);

        [DllImport("user32.dll")]
        private static extern IntPtr GetWindow(IntPtr hWnd, uint uCmd);

        [DllImport("dwmapi.dll")]
        private static extern int DwmGetWindowAttribute(IntPtr hwnd, int dwAttribute, out int pvAttribute, int cbAttribute);

        private delegate void WinEventDelegate(IntPtr hWinEventHook, uint eventType, IntPtr hwnd, int idObject, int idChild, uint dwEventThread, uint dwmsEventTime);

        [DllImport("user32.dll")]
        private static extern IntPtr SetWinEventHook(uint eventMin, uint eventMax, IntPtr hmodWinEventProc, WinEventDelegate lpfnWinEventProc, uint idProcess, uint idThread, uint dwFlags);

        [DllImport("user32.dll")]
        private static extern bool UnhookWinEvent(IntPtr hWinEventHook);

        [DllImport("user32.dll", SetLastError = true)]
        private static extern bool GetWindowRect(IntPtr hWnd, out RECT lpRect);

        [DllImport("user32.dll", CharSet = CharSet.Auto)]
        private static extern int GetClassName(IntPtr hWnd, StringBuilder lpClassName, int nMaxCount);

        [DllImport("user32.dll")]
        private static extern bool IsZoomed(IntPtr hWnd);

        [DllImport("user32.dll")]
        private static extern bool IsIconic(IntPtr hWnd);

        [DllImport("user32.dll")]
        private static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);

        private const int SW_RESTORE = 9;
        private const int GWL_STYLE = -16;
        private const int GWL_EXSTYLE = -20;
        private const long WS_THICKFRAME = 0x00040000L;
        private const long WS_EX_TOPMOST = 0x00000008L;
        private const long WS_EX_TOOLWINDOW = 0x00000080L;
        private const long WS_EX_NOACTIVATE = 0x08000000L;
        private const uint GW_HWNDNEXT = 2;
        private const uint GW_OWNER = 4;
        private const int DWMWA_CLOAKED = 14;
        private const uint EVENT_SYSTEM_FOREGROUND = 0x0003;
        private const uint WINEVENT_OUTOFCONTEXT = 0x0000;
        private const uint WINEVENT_SKIPOWNPROCESS = 0x0002;

        [DllImport("user32.dll", SetLastError = true)]
        private static extern bool SetWindowPos(IntPtr hWnd, IntPtr hWndInsertAfter, int X, int Y, int cx, int cy, uint uFlags);

        private const uint SWP_NOZORDER = 0x0004;
        private const uint SWP_FRAMECHANGED = 0x0020;

        private NotifyIcon trayIcon;
        private Process serverProcess;
        private string appDir;
        private string nodeExecutable;
        private System.Windows.Forms.Timer healthTimer;
        private bool? lastOnlineState = null;
        private int consecutiveOfflineChecks = 0;
        private DateTime lastAutoRestartAttempt = DateTime.MinValue;
        private volatile bool isManualRestartOrExit = false;
        private HotkeyReceiver hotkeyReceiver;
        private IntPtr lastForegroundHwnd = IntPtr.Zero;
        private IntPtr foregroundHook = IntPtr.Zero;
        private WinEventDelegate foregroundHookDelegate;

        public TrayAppContext()
        {
            string debugLog = Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "tray-debug.log");
            Program.SafeAppendLog(debugLog, string.Format("[{0}] TrayAppContext: Determining appDir...\n", DateTime.Now));

            appDir = Path.GetFullPath(Path.Combine(AppDomain.CurrentDomain.BaseDirectory, ".."));
            if (!File.Exists(Path.Combine(appDir, "server.js")))
            {
                appDir = AppDomain.CurrentDomain.BaseDirectory;
            }

            Program.SafeAppendLog(debugLog, string.Format("[{0}] TrayAppContext: appDir is {1}\n", DateTime.Now, appDir));

            EnsureStartupShortcutQuietly();
            FindNodeExecutable();
            Program.SafeAppendLog(debugLog, string.Format("[{0}] TrayAppContext: FindNodeExecutable done ({1})\n", DateTime.Now, nodeExecutable));

            EnsureServerRunning();
            Program.SafeAppendLog(debugLog, string.Format("[{0}] TrayAppContext: EnsureServerRunning done\n", DateTime.Now));

            SetupTray();
            Program.SafeAppendLog(debugLog, string.Format("[{0}] TrayAppContext: SetupTray done\n", DateTime.Now));

            InitHotkeys();
            InitForegroundHook();

            healthTimer = new System.Windows.Forms.Timer();
            healthTimer.Interval = 10000;
            healthTimer.Tick += (s, e) => CheckServerHealth();
            healthTimer.Start();
            Program.SafeAppendLog(debugLog, string.Format("[{0}] TrayAppContext: healthTimer started\n", DateTime.Now));
        }

        private void InitHotkeys()
        {
            try
            {
                hotkeyReceiver = new HotkeyReceiver();
                hotkeyReceiver.HotkeyCenterTriggered += () => CenterForegroundWindow(IntPtr.Zero);
                hotkeyReceiver.HotkeySaveTriggered += () => SaveCurrentWindowPreset(IntPtr.Zero);
                string debugLog = Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "tray-debug.log");
                Program.SafeAppendLog(debugLog, string.Format("[{0}] InitHotkeys: Win+Alt+C and Win+Alt+S registered\n", DateTime.Now));
            }
            catch (Exception ex)
            {
                string debugLog = Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "tray-debug.log");
                Program.SafeAppendLog(debugLog, string.Format("[{0}] InitHotkeys EXCEPTION: {1}\n", DateTime.Now, ex.Message));
            }
        }

        private void FindNodeExecutable()
        {
            string defaultPath = @"D:\HaveToTool\nodejs\node.exe";
            if (File.Exists(defaultPath))
            {
                nodeExecutable = defaultPath;
                return;
            }

            string pathEnv = Environment.GetEnvironmentVariable("PATH");
            if (!string.IsNullOrEmpty(pathEnv))
            {
                foreach (string p in pathEnv.Split(';'))
                {
                    try
                    {
                        string candidate = Path.Combine(p.Trim(), "node.exe");
                        if (File.Exists(candidate))
                        {
                            nodeExecutable = candidate;
                            return;
                        }
                    }
                    catch { }
                }
            }
            nodeExecutable = "node";
        }

        private bool IsPortListening(int port)
        {
            try
            {
                using (System.Net.Sockets.TcpClient tcp = new System.Net.Sockets.TcpClient())
                {
                    IAsyncResult ar = tcp.BeginConnect("127.0.0.1", port, null, null);
                    bool ok = ar.AsyncWaitHandle.WaitOne(400);
                    if (!ok) return false;
                    tcp.EndConnect(ar);
                    return true;
                }
            }
            catch
            {
                return false;
            }
        }

        private void EnsureServerRunning()
        {
            string debugLog = Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "tray-debug.log");
            Program.SafeAppendLog(debugLog, string.Format("[{0}] EnsureServerRunning: checking port 3600...\n", DateTime.Now));

            if (IsPortListening(3600))
            {
                Program.SafeAppendLog(debugLog, string.Format("[{0}] EnsureServerRunning: port 3600 is already listening\n", DateTime.Now));
                return;
            }

            // If a tracked serverProcess is still alive while port 3600 is unresponsive, terminate it before relaunching
            if (serverProcess != null)
            {
                try
                {
                    if (!serverProcess.HasExited)
                    {
                        Program.SafeAppendLog(debugLog, string.Format("[{0}] EnsureServerRunning: killing unresponsive serverProcess PID {1}...\n", DateTime.Now, serverProcess.Id));
                        serverProcess.Kill();
                        serverProcess.WaitForExit(3000);
                    }
                }
                catch { }
                try { serverProcess.Dispose(); } catch { }
                serverProcess = null;
            }

            Program.SafeAppendLog(debugLog, string.Format("[{0}] EnsureServerRunning: port 3600 not listening, starting node...\n", DateTime.Now));

            try
            {
                string outLog = Path.Combine(appDir, "runtime.log");
                string errLog = Path.Combine(appDir, "runtime.err.log");

                ProcessStartInfo psi = new ProcessStartInfo();
                psi.FileName = nodeExecutable;
                psi.Arguments = "server.js";
                psi.WorkingDirectory = appDir;
                psi.CreateNoWindow = true;
                psi.UseShellExecute = false;
                psi.RedirectStandardOutput = true;
                psi.RedirectStandardError = true;
                psi.StandardOutputEncoding = Encoding.UTF8;
                psi.StandardErrorEncoding = Encoding.UTF8;
                psi.WindowStyle = ProcessWindowStyle.Hidden;

                Process proc = new Process();
                proc.StartInfo = psi;
                proc.OutputDataReceived += (s, e) =>
                {
                    if (e.Data != null) Program.SafeAppendLog(outLog, e.Data + "\n");
                };
                proc.ErrorDataReceived += (s, e) =>
                {
                    if (e.Data != null) Program.SafeAppendLog(errLog, e.Data + "\n");
                };
                proc.Start();
                proc.BeginOutputReadLine();
                proc.BeginErrorReadLine();
                serverProcess = proc;
                Program.SafeAppendLog(debugLog, string.Format("[{0}] EnsureServerRunning: spawned serverProcess PID {1}\n", DateTime.Now, serverProcess != null ? serverProcess.Id : 0));
            }
            catch (Exception ex)
            {
                Program.SafeAppendLog(debugLog, string.Format("[{0}] EnsureServerRunning EXCEPTION: {1}\n", DateTime.Now, ex.Message));
            }
        }

        private void CheckServerHealth()
        {
            try
            {
                bool online = IsPortListening(3600);
                if (!lastOnlineState.HasValue || lastOnlineState.Value != online)
                {
                    lastOnlineState = online;
                    string debugLog = Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "tray-debug.log");
                    Program.SafeAppendLog(debugLog, string.Format("[{0}] CheckServerHealth: online state changed to {1}\n", DateTime.Now, online));
                }

                if (online)
                {
                    consecutiveOfflineChecks = 0;
                }
                else if (!isManualRestartOrExit)
                {
                    consecutiveOfflineChecks++;
                    if (consecutiveOfflineChecks >= 2 && (DateTime.Now - lastAutoRestartAttempt).TotalSeconds >= 30)
                    {
                        lastAutoRestartAttempt = DateTime.Now;
                        consecutiveOfflineChecks = 0;
                        string debugLog = Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "tray-debug.log");
                        Program.SafeAppendLog(debugLog, string.Format("[{0}] CheckServerHealth: port 3600 offline for 2+ checks, auto-relaunching server.js...\n", DateTime.Now));
                        ThreadPool.QueueUserWorkItem((state) => EnsureServerRunning());
                    }
                }

                if (trayIcon != null)
                {
                    if (online)
                    {
                        trayIcon.Text = "Pulse Monitor 脉冲监控大厅 (在线 :3600)";
                    }
                    else
                    {
                        trayIcon.Text = "Pulse Monitor (服务离线/自动拉起中...)";
                    }
                }
            }
            catch (Exception ex)
            {
                string debugLog = Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "tray-debug.log");
                Program.SafeAppendLog(debugLog, string.Format("[{0}] CheckServerHealth EXCEPTION: {1}\n", DateTime.Now, ex));
            }
        }

        private Icon CreatePulseIcon()
        {
            string localIco = Path.Combine(appDir, "icon.ico");
            if (File.Exists(localIco))
            {
                try { return new Icon(localIco, SystemInformation.SmallIconSize); } catch { }
                try { return new Icon(localIco); } catch { }
            }

            Bitmap bmp = new Bitmap(32, 32);
            using (Graphics g = Graphics.FromImage(bmp))
            {
                g.SmoothingMode = SmoothingMode.AntiAlias;
                g.PixelOffsetMode = PixelOffsetMode.HighQuality;

                using (GraphicsPath path = new GraphicsPath())
                {
                    path.AddEllipse(1, 1, 30, 30);
                    using (PathGradientBrush pgb = new PathGradientBrush(path))
                    {
                        pgb.CenterColor = Color.FromArgb(49, 46, 129);
                        pgb.SurroundColors = new Color[] { Color.FromArgb(15, 23, 42) };
                        g.FillPath(pgb, path);
                    }
                    using (Pen ringPen = new Pen(Color.FromArgb(99, 102, 241), 1.5f))
                    {
                        g.DrawPath(ringPen, path);
                    }
                }

                using (Pen cyanPen = new Pen(Color.FromArgb(120, 6, 182, 212), 1.2f))
                {
                    g.DrawEllipse(cyanPen, 6, 6, 20, 20);
                }

                using (Pen wavePen = new Pen(Color.FromArgb(244, 114, 182), 1.8f))
                {
                    PointF[] wave = new PointF[] {
                        new PointF(7, 16),
                        new PointF(11, 16),
                        new PointF(14, 10),
                        new PointF(17, 22),
                        new PointF(20, 16),
                        new PointF(25, 16)
                    };
                    g.DrawLines(wavePen, wave);
                }

                using (SolidBrush dotBrush = new SolidBrush(Color.FromArgb(16, 185, 129)))
                {
                    g.FillEllipse(dotBrush, 14, 14, 4, 4);
                }
            }

            IntPtr hIcon = bmp.GetHicon();
            return Icon.FromHandle(hIcon);
        }

        private void SetupTray()
        {
            trayIcon = new NotifyIcon();
            trayIcon.Icon = CreatePulseIcon();
            trayIcon.Text = "Pulse Monitor 脉冲监控大厅 (端口: 3600)";
            trayIcon.Visible = true;

            trayIcon.MouseClick += (s, e) =>
            {
                if (e.Button == MouseButtons.Left)
                {
                    OpenDashboardInBrowser();
                }
            };
            trayIcon.DoubleClick += (s, e) =>
            {
                OpenDashboardInBrowser();
            };

            ContextMenuStrip menu = new ContextMenuStrip();
            menu.Renderer = new DarkMenuRenderer();
            menu.BackColor = Color.FromArgb(24, 24, 28);
            menu.ForeColor = Color.FromArgb(226, 232, 240);
            menu.Font = new Font("Microsoft YaHei UI", 9.25f, FontStyle.Regular);
            menu.Padding = new Padding(3, 4, 3, 4);

            ToolStripMenuItem titleItem = new ToolStripMenuItem("Pulse Monitor // 个人脉冲看板");
            titleItem.Font = new Font("Microsoft YaHei UI", 9.25f, FontStyle.Bold);
            titleItem.Enabled = false;
            titleItem.Padding = new Padding(6, 6, 6, 6);
            menu.Items.Add(titleItem);

            menu.Items.Add(new ToolStripSeparator());

            ToolStripMenuItem centerWinItem = new ToolStripMenuItem("🖼️ 居中聚焦窗口 (Win+Alt+C)");
            centerWinItem.Padding = new Padding(4, 5, 4, 5);
            centerWinItem.Click += (s, e) => CenterForegroundWindow(lastForegroundHwnd);
            menu.Items.Add(centerWinItem);

            ToolStripMenuItem saveWinItem = new ToolStripMenuItem("📌 记忆当前窗口尺寸 (Win+Alt+S)");
            saveWinItem.Padding = new Padding(4, 5, 4, 5);
            saveWinItem.Click += (s, e) => SaveCurrentWindowPreset(lastForegroundHwnd);
            menu.Items.Add(saveWinItem);

            ToolStripMenuItem resetDwmItem = new ToolStripMenuItem("⚡ 恢复桌面流畅度 (重置 DWM)");
            resetDwmItem.Padding = new Padding(4, 5, 4, 5);
            resetDwmItem.Click += (s, e) => ResetDwmDesktop();
            menu.Items.Add(resetDwmItem);

            menu.Items.Add(new ToolStripSeparator());

            ToolStripMenuItem restartItem = new ToolStripMenuItem("🔄 重启 Pulse Monitor");
            restartItem.Padding = new Padding(4, 5, 4, 5);
            restartItem.Click += (s, e) => RestartServer();
            menu.Items.Add(restartItem);

            ToolStripMenuItem exitItem = new ToolStripMenuItem("❌ 退出 Pulse Monitor");
            exitItem.Padding = new Padding(4, 5, 4, 5);
            exitItem.Click += (s, e) => ExitApplication();
            menu.Items.Add(exitItem);

            menu.Opening += (s, e) =>
            {
                try
                {
                    IntPtr fg = GetForegroundWindow();
                    if (IsValidTargetWindow(fg))
                    {
                        lastForegroundHwnd = fg;
                    }
                    else if (!IsValidTargetWindow(lastForegroundHwnd))
                    {
                        IntPtr target = FindTopmostUserWindow();
                        if (target != IntPtr.Zero)
                        {
                            lastForegroundHwnd = target;
                        }
                    }
                }
                catch { }
            };

            trayIcon.ContextMenuStrip = menu;
        }

        private string GetPresetFilePath()
        {
            string dataDir = Path.Combine(appDir, "data");
            if (!Directory.Exists(dataDir))
            {
                try { Directory.CreateDirectory(dataDir); } catch { }
            }
            return Path.Combine(dataDir, "window_preset.json");
        }

        private void SavePreset(int width, int height, int top, double widthRatio, double topRatio)
        {
            try
            {
                string path = GetPresetFilePath();
                string json = string.Format(
                    "{{\n  \"width\": {0},\n  \"height\": {1},\n  \"top\": {2},\n  \"widthRatio\": {3:F3},\n  \"topRatio\": {4:F3}\n}}\n",
                    width, height, top, widthRatio, topRatio
                );
                File.WriteAllText(path, json);
            }
            catch { }
        }

        private WindowPreset LoadPreset()
        {
            try
            {
                string path = GetPresetFilePath();
                if (File.Exists(path))
                {
                    string text = File.ReadAllText(path);
                    WindowPreset p = new WindowPreset();
                    p.Width = ExtractInt(text, "width", 2048);
                    p.Height = ExtractInt(text, "height", 1440);
                    p.Top = ExtractInt(text, "top", 0);
                    p.WidthRatio = ExtractDouble(text, "widthRatio", 0.800);
                    p.TopRatio = ExtractDouble(text, "topRatio", 0.000);
                    return p;
                }
            }
            catch { }
            return new WindowPreset { Width = 2048, Height = 1440, Top = 0, WidthRatio = 0.800, TopRatio = 0.000 };
        }

        private static int ExtractInt(string json, string key, int fallback)
        {
            try
            {
                Match m = Regex.Match(json, "\"" + key + "\"\\s*:\\s*([0-9]+)");
                if (m.Success)
                {
                    return int.Parse(m.Groups[1].Value);
                }
            }
            catch { }
            return fallback;
        }

        private static double ExtractDouble(string json, string key, double fallback)
        {
            try
            {
                Match m = Regex.Match(json, "\"" + key + "\"\\s*:\\s*([0-9\\.]+)");
                if (m.Success)
                {
                    return double.Parse(m.Groups[1].Value, System.Globalization.CultureInfo.InvariantCulture);
                }
            }
            catch { }
            return fallback;
        }

        private void InitForegroundHook()
        {
            try
            {
                IntPtr cur = GetForegroundWindow();
                if (IsValidTargetWindow(cur))
                {
                    lastForegroundHwnd = cur;
                }

                foregroundHookDelegate = new WinEventDelegate(OnForegroundWindowChanged);
                foregroundHook = SetWinEventHook(
                    EVENT_SYSTEM_FOREGROUND,
                    EVENT_SYSTEM_FOREGROUND,
                    IntPtr.Zero,
                    foregroundHookDelegate,
                    0,
                    0,
                    WINEVENT_OUTOFCONTEXT | WINEVENT_SKIPOWNPROCESS
                );
            }
            catch { }
        }

        private void OnForegroundWindowChanged(IntPtr hWinEventHook, uint eventType, IntPtr hwnd, int idObject, int idChild, uint dwEventThread, uint dwmsEventTime)
        {
            try
            {
                if (IsValidTargetWindow(hwnd))
                {
                    lastForegroundHwnd = hwnd;
                }
            }
            catch { }
        }

        private bool IsValidTargetWindow(IntPtr hwnd)
        {
            if (hwnd == IntPtr.Zero || !IsWindow(hwnd) || !IsWindowVisible(hwnd))
            {
                return false;
            }
            if (hwnd == GetDesktopWindow() || hwnd == GetShellWindow())
            {
                return false;
            }
            if (GetWindow(hwnd, GW_OWNER) != IntPtr.Zero)
            {
                return false;
            }

            try
            {
                uint pid = 0;
                GetWindowThreadProcessId(hwnd, out pid);
                if (pid == (uint)Process.GetCurrentProcess().Id)
                {
                    return false;
                }
            }
            catch { }

            if (GetWindowTextLength(hwnd) <= 0)
            {
                return false;
            }

            long style = GetWindowLongAny(hwnd, GWL_STYLE);
            if ((style & WS_THICKFRAME) == 0)
            {
                return false;
            }

            long exStyle = GetWindowLongAny(hwnd, GWL_EXSTYLE);
            if ((exStyle & WS_EX_TOOLWINDOW) != 0 || (exStyle & WS_EX_NOACTIVATE) != 0)
            {
                return false;
            }

            RECT r;
            if (!GetWindowRect(hwnd, out r) || (r.Right - r.Left) < 200 || (r.Bottom - r.Top) < 150)
            {
                return false;
            }

            try
            {
                int cloaked = 0;
                if (DwmGetWindowAttribute(hwnd, DWMWA_CLOAKED, out cloaked, sizeof(int)) == 0 && cloaked != 0)
                {
                    return false;
                }
            }
            catch { }

            StringBuilder sb = new StringBuilder(256);
            GetClassName(hwnd, sb, 256);
            string cls = sb.ToString();
            if (cls == "Shell_TrayWnd" ||
                cls == "Shell_SecondaryTrayWnd" ||
                cls == "Progman" ||
                cls == "WorkerW" ||
                cls == "NotifyIconOverflowWindow" ||
                cls == "TopLevelWindowForOverflowXamlIsland" ||
                cls == "Windows.UI.Core.CoreWindow" ||
                cls == "TaskListThumbnailWnd" ||
                cls == "#32768")
            {
                return false;
            }

            return true;
        }

        private IntPtr FindTopmostUserWindow()
        {
            IntPtr fg = GetForegroundWindow();
            if (IsValidTargetWindow(fg))
            {
                return fg;
            }

            IntPtr cur = GetTopWindow(IntPtr.Zero);
            int guard = 0;
            while (cur != IntPtr.Zero && guard < 1000)
            {
                if (IsValidTargetWindow(cur) && !IsIconic(cur))
                {
                    long ex = GetWindowLongAny(cur, GWL_EXSTYLE);
                    if ((ex & WS_EX_TOPMOST) == 0)
                    {
                        return cur;
                    }
                }
                cur = GetWindow(cur, GW_HWNDNEXT);
                guard++;
            }
            return IntPtr.Zero;
        }

        private IntPtr ResolveTargetWindow(IntPtr targetHwnd)
        {
            if (targetHwnd != IntPtr.Zero && IsValidTargetWindow(targetHwnd))
            {
                return targetHwnd;
            }
            IntPtr topmost = FindTopmostUserWindow();
            if (topmost != IntPtr.Zero)
            {
                return topmost;
            }
            if (IsValidTargetWindow(lastForegroundHwnd))
            {
                return lastForegroundHwnd;
            }
            return IntPtr.Zero;
        }

        private void CenterForegroundWindow(IntPtr targetHwnd)
        {
            try
            {
                IntPtr fg = ResolveTargetWindow(targetHwnd);
                if (fg == IntPtr.Zero)
                {
                    return;
                }

                if (IsIconic(fg) || IsZoomed(fg))
                {
                    ShowWindow(fg, SW_RESTORE);
                    Thread.Sleep(40);
                }

                Screen screen = Screen.FromHandle(fg);
                Rectangle work = screen.WorkingArea;
                WindowPreset preset = LoadPreset();

                double widthRatio = (preset != null && preset.WidthRatio > 0.1 && preset.WidthRatio < 0.99) ? preset.WidthRatio : 0.800;
                double topRatio = (preset != null && preset.TopRatio >= 0.0 && preset.TopRatio < 0.5) ? preset.TopRatio : 0.000;

                int targetWidth = (int)(work.Width * widthRatio);
                int targetX = work.Left + (work.Width - targetWidth) / 2;
                int targetY = work.Top + (int)(work.Height * topRatio);
                int targetHeight = work.Bottom - targetY;

                SetWindowPos(fg, IntPtr.Zero, targetX, targetY, targetWidth, targetHeight,
                    SWP_NOZORDER | SWP_FRAMECHANGED);
                SetForegroundWindow(fg);

                StringBuilder clsSb = new StringBuilder(128);
                GetClassName(fg, clsSb, 128);
                string debugLog = Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "tray-debug.log");
                Program.SafeAppendLog(debugLog, string.Format("[{0}] Centered window 0x{1:X} ({2}): pos=({3},{4}) size=({5}x{6})\n",
                    DateTime.Now, fg.ToInt64(), clsSb.ToString(), targetX, targetY, targetWidth, targetHeight));
            }
            catch (Exception ex)
            {
                string debugLog = Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "tray-debug.log");
                Program.SafeAppendLog(debugLog, string.Format("[{0}] CenterForegroundWindow EXCEPTION: {1}\n", DateTime.Now, ex.Message));
            }
        }

        private void SaveCurrentWindowPreset(IntPtr targetHwnd)
        {
            try
            {
                IntPtr fg = ResolveTargetWindow(targetHwnd);
                if (fg == IntPtr.Zero)
                {
                    return;
                }

                RECT rect;
                if (!GetWindowRect(fg, out rect)) return;

                int w = rect.Right - rect.Left;
                int h = rect.Bottom - rect.Top;
                Screen screen = Screen.FromHandle(fg);
                Rectangle work = screen.WorkingArea;
                int top = Math.Max(0, rect.Top - work.Top);
                double widthRatio = (double)w / work.Width;
                double topRatio = (double)top / work.Height;

                SavePreset(w, h, top, widthRatio, topRatio);

                if (trayIcon != null)
                {
                    trayIcon.ShowBalloonTip(2000, "Pulse Monitor",
                        string.Format("已保存窗口预设: {0}x{1} (占比 {2:P0})", w, h, widthRatio),
                        ToolTipIcon.Info);
                }
            }
            catch (Exception ex)
            {
                string debugLog = Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "tray-debug.log");
                Program.SafeAppendLog(debugLog, string.Format("[{0}] SaveCurrentWindowPreset EXCEPTION: {1}\n", DateTime.Now, ex.Message));
            }
        }

        private void RestartServer()
        {
            isManualRestartOrExit = true;
            ThreadPool.QueueUserWorkItem((state) =>
            {
                string debugLog = Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "tray-debug.log");
                Program.SafeAppendLog(debugLog, string.Format("[{0}] RestartServer: initiated by user...\n", DateTime.Now));

                try
                {
                    if (trayIcon != null)
                    {
                        trayIcon.ShowBalloonTip(2000, "Pulse Monitor", "正在平稳重启服务...", ToolTipIcon.Info);
                    }

                    // 1. Terminate current tracked serverProcess
                    if (serverProcess != null && !serverProcess.HasExited)
                    {
                        try
                        {
                            serverProcess.Kill();
                            serverProcess.WaitForExit(3000);
                        }
                        catch { }
                    }

                    // 2. Terminate any lingering process listening on 3600
                    try
                    {
                        ProcessStartInfo psi = new ProcessStartInfo("cmd.exe", "/c for /f \"tokens=5\" %a in ('netstat -aon ^| findstr \":3600\" ^| findstr \"LISTENING\"') do taskkill /F /PID %a")
                        {
                            CreateNoWindow = true,
                            UseShellExecute = false
                        };
                        using (Process p = Process.Start(psi))
                        {
                            if (p != null) p.WaitForExit(3000);
                        }
                    }
                    catch { }

                    System.Threading.Thread.Sleep(1200);

                    // 3. Launch fresh server process
                    ProcessStartInfo startPsi = new ProcessStartInfo();
                    startPsi.FileName = nodeExecutable;
                    startPsi.Arguments = "server.js";
                    startPsi.WorkingDirectory = appDir;
                    startPsi.CreateNoWindow = true;
                    startPsi.UseShellExecute = false;
                    startPsi.WindowStyle = ProcessWindowStyle.Hidden;

                    serverProcess = Process.Start(startPsi);
                    Program.SafeAppendLog(debugLog, string.Format("[{0}] RestartServer: spawned new serverProcess PID {1}\n", DateTime.Now, serverProcess != null ? serverProcess.Id : 0));

                    // 4. Poll until port 3600 is online
                    bool isOnline = false;
                    for (int i = 0; i < 20; i++)
                    {
                        System.Threading.Thread.Sleep(500);
                        if (IsPortListening(3600))
                        {
                            isOnline = true;
                            break;
                        }
                    }

                    CheckServerHealth();

                    if (trayIcon != null)
                    {
                        if (isOnline)
                        {
                            trayIcon.ShowBalloonTip(2500, "Pulse Monitor", "✅ Pulse 服务重启成功 (3600 在线)", ToolTipIcon.Info);
                        }
                        else
                        {
                            trayIcon.ShowBalloonTip(3000, "Pulse Monitor", "⚠️ 重启进程已拉起，端口仍在初始化中...", ToolTipIcon.Warning);
                        }
                    }
                }
                catch (Exception ex)
                {
                    Program.SafeAppendLog(debugLog, string.Format("[{0}] RestartServer EXCEPTION: {1}\n", DateTime.Now, ex.Message));
                    if (trayIcon != null)
                    {
                        trayIcon.ShowBalloonTip(3000, "Pulse Monitor", "重启失败: " + ex.Message, ToolTipIcon.Error);
                    }
                }
                finally
                {
                    isManualRestartOrExit = false;
                    consecutiveOfflineChecks = 0;
                }
            });
        }

        private void OpenDashboardInBrowser()
        {
            try
            {
                Process.Start(new ProcessStartInfo("http://localhost:3600") { UseShellExecute = true });
            }
            catch (Exception ex)
            {
                MessageBox.Show("打开浏览器失败: " + ex.Message, "Pulse Monitor", MessageBoxButtons.OK, MessageBoxIcon.Error);
            }
        }

        private void ResetDwmDesktop()
        {
            ThreadPool.QueueUserWorkItem((state) =>
            {
                string debugLog = Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "tray-debug.log");
                Program.SafeAppendLog(debugLog, string.Format("[{0}] ResetDwmDesktop: requested by user...\n", DateTime.Now));

                try
                {
                    bool ranViaTask = false;
                    try
                    {
                        ProcessStartInfo taskPsi = new ProcessStartInfo("schtasks.exe", "/run /tn \"Pulse_ResetDWM\"")
                        {
                            WindowStyle = ProcessWindowStyle.Hidden,
                            CreateNoWindow = true,
                            UseShellExecute = false
                        };
                        using (Process p = Process.Start(taskPsi))
                        {
                            if (p != null)
                            {
                                p.WaitForExit(1500);
                                if (p.ExitCode == 0) ranViaTask = true;
                            }
                        }
                    }
                    catch { }

                    if (!ranViaTask)
                    {
                        ProcessStartInfo psi = new ProcessStartInfo
                        {
                            FileName = "cmd.exe",
                            Arguments = "/c taskkill /f /im dwm.exe",
                            Verb = "runas",
                            WindowStyle = ProcessWindowStyle.Hidden,
                            UseShellExecute = true
                        };
                        Process.Start(psi);
                    }

                    Program.SafeAppendLog(debugLog, string.Format("[{0}] ResetDwmDesktop: executed (ranViaTask={1}).\n", DateTime.Now, ranViaTask));
                }
                catch (Exception ex)
                {
                    Program.SafeAppendLog(debugLog, string.Format("[{0}] ResetDwmDesktop ERROR: {1}\n", DateTime.Now, ex.Message));
                }
            });
        }

        private string GetStartupShortcutPath()
        {
            string startupFolder = Environment.GetFolderPath(Environment.SpecialFolder.Startup);
            return Path.Combine(startupFolder, "Pulse Monitor.lnk");
        }

        private void EnsureStartupShortcutQuietly()
        {
            try
            {
                string lnkPath = GetStartupShortcutPath();
                if (!File.Exists(lnkPath))
                {
                    CreateShortcut(lnkPath, Application.ExecutablePath, appDir, "Pulse Monitor 脉冲监控系统托盘");
                }
            }
            catch { }
        }

        private void CreateShortcut(string shortcutPath, string targetPath, string workingDir, string description)
        {
            Type shellType = Type.GetTypeFromProgID("WScript.Shell");
            if (shellType != null)
            {
                object shell = Activator.CreateInstance(shellType);
                object shortcut = shellType.InvokeMember("CreateShortcut", BindingFlags.InvokeMethod, null, shell, new object[] { shortcutPath });
                Type scType = shortcut.GetType();
                scType.InvokeMember("TargetPath", BindingFlags.SetProperty, null, shortcut, new object[] { targetPath });
                scType.InvokeMember("WorkingDirectory", BindingFlags.SetProperty, null, shortcut, new object[] { workingDir });
                scType.InvokeMember("Description", BindingFlags.SetProperty, null, shortcut, new object[] { description });
                scType.InvokeMember("Save", BindingFlags.InvokeMethod, null, shortcut, null);
            }
        }

        private void ExitApplication()
        {
            isManualRestartOrExit = true;
            if (foregroundHook != IntPtr.Zero)
            {
                try { UnhookWinEvent(foregroundHook); } catch { }
                foregroundHook = IntPtr.Zero;
            }
            if (hotkeyReceiver != null)
            {
                try { hotkeyReceiver.Dispose(); } catch { }
                hotkeyReceiver = null;
            }

            if (healthTimer != null)
            {
                healthTimer.Stop();
                healthTimer.Dispose();
            }

            if (trayIcon != null)
            {
                trayIcon.Visible = false;
                trayIcon.Dispose();
            }

            if (serverProcess != null && !serverProcess.HasExited)
            {
                try
                {
                    serverProcess.Kill();
                }
                catch { }
            }

            try
            {
                ProcessStartInfo psi = new ProcessStartInfo("taskkill", "/F /IM node.exe /FI \"WINDOWTITLE eq Pulse*\"")
                {
                    CreateNoWindow = true,
                    UseShellExecute = false
                };
                Process.Start(psi);
            }
            catch { }

            ExitThread();
        }
    }
}
