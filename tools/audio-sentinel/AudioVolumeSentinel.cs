using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Windows.Forms;

namespace PulseAudioSentinel
{
    static class Program
    {
        private static Mutex singleInstanceMutex;
        private static string rootDir;
        private static string eventsFile;
        private static string statusFile;
        private static readonly object fileLock = new object();

        private static IMMDeviceEnumerator deviceEnumerator;
        private static NotificationClient notifClient;
        private static IAudioEndpointVolume currentEndpointVolume;
        private static VolumeCallback volumeCallback;
        private static string currentEndpointId = "";
        private static string currentEndpointName = "";
        private static int lastVolumePct = -1;
        private static bool lastMuted = false;

        // Burst tracking for rapid HID key-repeat jumps (e.g. +2% x 30 in 1s)
        private static DateTime burstWindowStart = DateTime.MinValue;
        private static int burstStartVolume = -1;
        private static DateTime lastBurstLoggedAt = DateTime.MinValue;

        // Raw Input HID source tracking
        private static readonly object hidLock = new object();
        private static string lastHidDevice = "";
        private static string lastHidDetail = "";
        private static DateTime lastHidAt = DateTime.MinValue;

        [DllImport("user32.dll")]
        private static extern IntPtr GetForegroundWindow();

        [DllImport("user32.dll")]
        private static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint lpdwProcessId);

        [DllImport("user32.dll", CharSet = CharSet.Unicode)]
        private static extern int GetWindowText(IntPtr hWnd, StringBuilder lpString, int nMaxCount);

        [DllImport("user32.dll", SetLastError = true)]
        private static extern bool RegisterRawInputDevices(RAWINPUTDEVICE[] pRawInputDevices, uint uiNumDevices, uint cbSize);

        [DllImport("user32.dll", SetLastError = true)]
        private static extern uint GetRawInputData(IntPtr hRawInput, uint uiCommand, IntPtr pData, ref uint pcbSize, uint cbSizeHeader);

        [DllImport("user32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
        private static extern uint GetRawInputDeviceInfo(IntPtr hDevice, uint uiCommand, StringBuilder pData, ref uint pcbSize);

        class SentinelForm : Form
        {
            public SentinelForm()
            {
                this.ShowInTaskbar = false;
                this.WindowState = FormWindowState.Minimized;
                this.FormBorderStyle = FormBorderStyle.None;
                this.Opacity = 0;
            }
            protected override void SetVisibleCore(bool value)
            {
                base.SetVisibleCore(false);
            }
            protected override void OnHandleCreated(EventArgs e)
            {
                base.OnHandleCreated(e);
                RegisterRawInput(this.Handle);
            }
            protected override void WndProc(ref Message m)
            {
                if (m.Msg == 0x00FF) // WM_INPUT
                {
                    ProcessRawInput(m.LParam);
                }
                base.WndProc(ref m);
            }
        }

        private static void RegisterRawInput(IntPtr hwnd)
        {
            try
            {
                RAWINPUTDEVICE[] rids = new RAWINPUTDEVICE[2];
                // Consumer Control (Volume Up/Down, Media keys)
                rids[0] = new RAWINPUTDEVICE { usUsagePage = 0x0C, usUsage = 0x01, dwFlags = 0x00000100, hwndTarget = hwnd }; // RIDEV_INPUTSINK
                // Keyboard (VK_VOLUME_UP / VK_VOLUME_DOWN)
                rids[1] = new RAWINPUTDEVICE { usUsagePage = 0x01, usUsage = 0x06, dwFlags = 0x00000100, hwndTarget = hwnd }; // RIDEV_INPUTSINK
                RegisterRawInputDevices(rids, 2, (uint)Marshal.SizeOf(typeof(RAWINPUTDEVICE)));
            }
            catch { }
        }

        private static void ProcessRawInput(IntPtr hRawInput)
        {
            try
            {
                uint dwSize = 0;
                uint headerSize = (uint)Marshal.SizeOf(typeof(RAWINPUTHEADER));
                GetRawInputData(hRawInput, 0x10000003, IntPtr.Zero, ref dwSize, headerSize);
                if (dwSize == 0 || dwSize > 4096) return;

                IntPtr buffer = Marshal.AllocHGlobal((int)dwSize);
                try
                {
                    if (GetRawInputData(hRawInput, 0x10000003, buffer, ref dwSize, headerSize) == dwSize)
                    {
                        RAWINPUTHEADER header = (RAWINPUTHEADER)Marshal.PtrToStructure(buffer, typeof(RAWINPUTHEADER));
                        bool isVolumeRelated = false;
                        string detail = "";

                        if (header.dwType == 1) // RIM_TYPEKEYBOARD
                        {
                            RAWKEYBOARD kb = (RAWKEYBOARD)Marshal.PtrToStructure(new IntPtr(buffer.ToInt64() + headerSize), typeof(RAWKEYBOARD));
                            if (kb.VKey == 0xAF || kb.VKey == 0xAE || kb.VKey == 0xAD) // VK_VOLUME_UP/DOWN/MUTE
                            {
                                isVolumeRelated = true;
                                detail = "Keyboard_VK_0x" + kb.VKey.ToString("X2");
                            }
                        }
                        else if (header.dwType == 2) // RIM_TYPEHID (Consumer Control)
                        {
                            isVolumeRelated = true;
                            detail = "HID_ConsumerControl";
                        }

                        if (isVolumeRelated)
                        {
                            string devName = "UnknownDevice";
                            if (header.hDevice != IntPtr.Zero)
                            {
                                uint charCount = 260;
                                StringBuilder sb = new StringBuilder(260);
                                if (GetRawInputDeviceInfo(header.hDevice, 0x20000007, sb, ref charCount) > 0) // RIDI_DEVICENAME
                                {
                                    devName = sb.ToString();
                                }
                            }
                            lock (hidLock)
                            {
                                lastHidDevice = devName;
                                lastHidDetail = detail;
                                lastHidAt = DateTime.UtcNow;
                            }
                        }
                    }
                }
                finally
                {
                    Marshal.FreeHGlobal(buffer);
                }
            }
            catch { }
        }

        [STAThread]
        static void Main()
        {
            bool createdNew = false;
            try
            {
                singleInstanceMutex = new Mutex(true, "PulseMonitor_AudioVolumeSentinel_Mutex_v1", out createdNew);
            }
            catch
            {
                return;
            }
            if (!createdNew) return;

            string exeDir = AppDomain.CurrentDomain.BaseDirectory;
            // Expected path: <root>/tools/audio-sentinel/AudioVolumeSentinel.exe
            rootDir = Path.GetFullPath(Path.Combine(exeDir, "..", ".."));
            string dataDir = Path.Combine(rootDir, "data");
            string logsDir = Path.Combine(dataDir, "logs");
            Directory.CreateDirectory(dataDir);
            Directory.CreateDirectory(logsDir);
            eventsFile = Path.Combine(dataDir, "audio_volume_events.json");
            statusFile = Path.Combine(logsDir, "audio_sentinel_status.json");

            try
            {
                deviceEnumerator = (IMMDeviceEnumerator)new MMDeviceEnumerator();
                notifClient = new NotificationClient();
                deviceEnumerator.RegisterEndpointNotificationCallback(notifClient);
                AttachDefaultEndpoint(false, "startup");
            }
            catch (Exception ex)
            {
                WriteStatus("error", ex.Message);
            }

            System.Windows.Forms.Timer heartbeat = new System.Windows.Forms.Timer();
            heartbeat.Interval = 30000;
            heartbeat.Tick += (s, e) => WriteStatus("running", null);
            heartbeat.Start();

            SentinelForm form = new SentinelForm();
            var _ = form.Handle; // Force handle creation for WM_INPUT
            Application.Run(form);
        }

        private static void AttachDefaultEndpoint(bool isSwitchEvent, string reason)
        {
            lock (fileLock)
            {
                try
                {
                    if (currentEndpointVolume != null && volumeCallback != null)
                    {
                        try { currentEndpointVolume.UnregisterControlChangeNotify(volumeCallback); } catch { }
                        try { Marshal.ReleaseComObject(currentEndpointVolume); } catch { }
                        currentEndpointVolume = null;
                    }

                    IMMDevice dev = null;
                    int hr = deviceEnumerator.GetDefaultAudioEndpoint(0, 1, out dev); // eRender=0, eMultimedia=1
                    if (hr != 0 || dev == null)
                    {
                        WriteStatus("no_device", "GetDefaultAudioEndpoint hr=" + hr);
                        return;
                    }

                    string newId = "";
                    dev.GetId(out newId);
                    string newName = GetDeviceFriendlyName(dev);

                    Guid iidEpv = typeof(IAudioEndpointVolume).GUID;
                    object epvObj;
                    dev.Activate(ref iidEpv, 23, IntPtr.Zero, out epvObj);
                    currentEndpointVolume = (IAudioEndpointVolume)epvObj;

                    float volScalar = 0f;
                    bool muted = false;
                    currentEndpointVolume.GetMasterVolumeLevelScalar(out volScalar);
                    currentEndpointVolume.GetMute(out muted);
                    int volPct = (int)Math.Round(volScalar * 100.0f);

                    string prevId = currentEndpointId;
                    string prevName = currentEndpointName;
                    int prevVol = lastVolumePct;

                    currentEndpointId = newId ?? "";
                    currentEndpointName = newName ?? "Unknown";
                    lastVolumePct = volPct;
                    lastMuted = muted;
                    burstWindowStart = DateTime.UtcNow;
                    burstStartVolume = volPct;

                    volumeCallback = new VolumeCallback();
                    currentEndpointVolume.RegisterControlChangeNotify(volumeCallback);

                    Marshal.ReleaseComObject(dev);

                    if (isSwitchEvent && !string.Equals(prevId, currentEndpointId, StringComparison.OrdinalIgnoreCase))
                    {
                        RecordForensicEvent("endpoint_switched", prevVol, volPct, volPct - (prevVol >= 0 ? prevVol : volPct), muted, Guid.Empty, "default_device_changed:" + prevName + "->" + currentEndpointName);
                    }
                    WriteStatus("running", null);
                }
                catch (Exception ex)
                {
                    WriteStatus("error", ex.Message);
                }
            }
        }

        public static void HandleVolumeNotify(Guid eventContext, bool muted, float masterVolume)
        {
            int newPct = (int)Math.Round(masterVolume * 100.0f);
            DateTime now = DateTime.UtcNow;
            bool shouldRecord = false;
            string eventType = "volume_change";
            int refPrevVol = lastVolumePct >= 0 ? lastVolumePct : newPct;
            int stepDelta = newPct - refPrevVol;

            lock (fileLock)
            {
                if (burstWindowStart == DateTime.MinValue || (now - burstWindowStart).TotalSeconds > 2.5)
                {
                    burstWindowStart = now;
                    burstStartVolume = refPrevVol;
                }
                int burstDelta = newPct - burstStartVolume;

                if (Math.Abs(stepDelta) >= 15)
                {
                    shouldRecord = true;
                    eventType = stepDelta > 0 ? "volume_spike" : "volume_drop";
                }
                else if (Math.Abs(burstDelta) >= 20 && (now - lastBurstLoggedAt).TotalSeconds > 2.5)
                {
                    shouldRecord = true;
                    eventType = burstDelta > 0 ? "volume_burst_up" : "volume_burst_down";
                    refPrevVol = burstStartVolume;
                    stepDelta = burstDelta;
                    lastBurstLoggedAt = now;
                }
                else if (newPct >= 90 && refPrevVol < 75)
                {
                    shouldRecord = true;
                    eventType = "volume_high_threshold";
                }

                lastVolumePct = newPct;
                lastMuted = muted;
                WriteStatus("running", null);
            }

            if (shouldRecord)
            {
                ThreadPool.QueueUserWorkItem(_ =>
                {
                    RecordForensicEvent(eventType, refPrevVol, newPct, stepDelta, muted, eventContext, "coreaudio_notify");
                });
            }
        }

        public static void HandleDefaultDeviceChanged()
        {
            ThreadPool.QueueUserWorkItem(_ =>
            {
                Thread.Sleep(150);
                AttachDefaultEndpoint(true, "OnDefaultDeviceChanged");
            });
        }

        private static void RecordForensicEvent(string eventType, int prevVol, int newVol, int delta, bool muted, Guid eventContext, string trigger)
        {
            try
            {
                string fgApp = "";
                int fgPid = 0;
                string fgTitle = "";
                try
                {
                    IntPtr hwnd = GetForegroundWindow();
                    if (hwnd != IntPtr.Zero)
                    {
                        uint pid = 0;
                        GetWindowThreadProcessId(hwnd, out pid);
                        fgPid = (int)pid;
                        if (fgPid > 0)
                        {
                            using (Process p = Process.GetProcessById(fgPid))
                            {
                                fgApp = p.ProcessName;
                            }
                        }
                        StringBuilder sb = new StringBuilder(256);
                        GetWindowText(hwnd, sb, sb.Capacity);
                        fgTitle = sb.ToString();
                    }
                }
                catch { }

                List<string> activeSessions = GetActiveAudioSessions();
                string hidSrc = "";
                string hidDet = "";
                lock (hidLock)
                {
                    if ((DateTime.UtcNow - lastHidAt).TotalSeconds <= 4.0)
                    {
                        hidSrc = lastHidDevice;
                        hidDet = lastHidDetail;
                    }
                }

                StringBuilder json = new StringBuilder();
                json.Append("{");
                json.AppendFormat("\"timestamp\":\"{0}\",", DateTime.Now.ToString("yyyy-MM-ddTHH:mm:ss.fffzzz"));
                json.AppendFormat("\"eventType\":\"{0}\",", EscapeJson(eventType));
                json.AppendFormat("\"trigger\":\"{0}\",", EscapeJson(trigger));
                json.AppendFormat("\"endpointId\":\"{0}\",", EscapeJson(currentEndpointId));
                json.AppendFormat("\"endpointName\":\"{0}\",", EscapeJson(currentEndpointName));
                json.AppendFormat("\"prevVolume\":{0},", prevVol);
                json.AppendFormat("\"newVolume\":{0},", newVol);
                json.AppendFormat("\"delta\":{0},", delta);
                json.AppendFormat("\"muted\":{0},", muted ? "true" : "false");
                json.AppendFormat("\"eventContextGuid\":\"{0}\",", eventContext.ToString());
                json.AppendFormat("\"hidSource\":\"{0}\",", EscapeJson(hidSrc));
                json.AppendFormat("\"hidDetail\":\"{0}\",", EscapeJson(hidDet));
                json.AppendFormat("\"foregroundApp\":\"{0}\",", EscapeJson(fgApp));
                json.AppendFormat("\"foregroundPid\":{0},", fgPid);
                json.AppendFormat("\"foregroundTitle\":\"{0}\",", EscapeJson(fgTitle));
                json.Append("\"activeAudioSessions\":[");
                for (int i = 0; i < activeSessions.Count; i++)
                {
                    if (i > 0) json.Append(",");
                    json.AppendFormat("\"{0}\"", EscapeJson(activeSessions[i]));
                }
                json.Append("]}");

                lock (fileLock)
                {
                    List<string> lines = new List<string>();
                    if (File.Exists(eventsFile))
                    {
                        try
                        {
                            string existing = File.ReadAllText(eventsFile, Encoding.UTF8).Trim();
                            if (existing.StartsWith("[") && existing.EndsWith("]"))
                            {
                                string inner = existing.Substring(1, existing.Length - 2).Trim();
                                if (inner.Length > 0)
                                {
                                    // Keep newline-delimited JSON objects inside array
                                    string[] rawItems = inner.Split(new[] { "\n" }, StringSplitOptions.RemoveEmptyEntries);
                                    foreach (string item in rawItems)
                                    {
                                        string clean = item.Trim().TrimEnd(',');
                                        if (clean.StartsWith("{") && clean.EndsWith("}"))
                                        {
                                            lines.Add(clean);
                                        }
                                    }
                                }
                            }
                        }
                        catch { }
                    }
                    lines.Insert(0, json.ToString());
                    if (lines.Count > 100) lines.RemoveRange(100, lines.Count - 100);

                    StringBuilder outArr = new StringBuilder();
                    outArr.Append("[\n");
                    for (int i = 0; i < lines.Count; i++)
                    {
                        outArr.Append("  ").Append(lines[i]);
                        if (i < lines.Count - 1) outArr.Append(",");
                        outArr.Append("\n");
                    }
                    outArr.Append("]\n");
                    File.WriteAllText(eventsFile, outArr.ToString(), new UTF8Encoding(false));
                }
            }
            catch { }
        }

        private static List<string> GetActiveAudioSessions()
        {
            List<string> result = new List<string>();
            try
            {
                IMMDeviceEnumerator enumr = (IMMDeviceEnumerator)new MMDeviceEnumerator();
                IMMDevice dev = null;
                if (enumr.GetDefaultAudioEndpoint(0, 1, out dev) == 0 && dev != null)
                {
                    Guid iidMgr = typeof(IAudioSessionManager2).GUID;
                    object mgrObj;
                    if (dev.Activate(ref iidMgr, 23, IntPtr.Zero, out mgrObj) == 0 && mgrObj != null)
                    {
                        IAudioSessionManager2 mgr = (IAudioSessionManager2)mgrObj;
                        IAudioSessionEnumerator sessionEnum;
                        if (mgr.GetSessionEnumerator(out sessionEnum) == 0 && sessionEnum != null)
                        {
                            int count = 0;
                            sessionEnum.GetCount(out count);
                            for (int i = 0; i < count; i++)
                            {
                                IAudioSessionControl ctrl;
                                if (sessionEnum.GetSession(i, out ctrl) == 0 && ctrl != null)
                                {
                                    int state = 0;
                                    ctrl.GetState(out state);
                                    if (state == 1) // AudioSessionStateActive
                                    {
                                        IAudioSessionControl2 ctrl2 = ctrl as IAudioSessionControl2;
                                        if (ctrl2 != null)
                                        {
                                            uint pid = 0;
                                            ctrl2.GetProcessId(out pid);
                                            string pname = "pid:" + pid;
                                            if (pid > 0)
                                            {
                                                try { using (Process p = Process.GetProcessById((int)pid)) { pname = p.ProcessName + "(" + pid + ")"; } } catch { }
                                            }
                                            result.Add(pname);
                                        }
                                    }
                                    Marshal.ReleaseComObject(ctrl);
                                }
                            }
                            Marshal.ReleaseComObject(sessionEnum);
                        }
                        Marshal.ReleaseComObject(mgr);
                    }
                    Marshal.ReleaseComObject(dev);
                }
                Marshal.ReleaseComObject(enumr);
            }
            catch { }
            return result;
        }

        private static void WriteStatus(string state, string error)
        {
            try
            {
                int pid = Process.GetCurrentProcess().Id;
                StringBuilder sb = new StringBuilder();
                sb.Append("{");
                sb.AppendFormat("\"state\":\"{0}\",", EscapeJson(state));
                sb.AppendFormat("\"pid\":{0},", pid);
                sb.AppendFormat("\"endpointId\":\"{0}\",", EscapeJson(currentEndpointId));
                sb.AppendFormat("\"endpointName\":\"{0}\",", EscapeJson(currentEndpointName));
                sb.AppendFormat("\"volume\":{0},", lastVolumePct);
                sb.AppendFormat("\"muted\":{0},", lastMuted ? "true" : "false");
                sb.AppendFormat("\"error\":{0},", error == null ? "null" : "\"" + EscapeJson(error) + "\"");
                sb.AppendFormat("\"updatedAt\":\"{0}\"", DateTime.Now.ToString("yyyy-MM-ddTHH:mm:ss.fffzzz"));
                sb.Append("}\n");
                File.WriteAllText(statusFile, sb.ToString(), new UTF8Encoding(false));
            }
            catch { }
        }

        private static string GetDeviceFriendlyName(IMMDevice dev)
        {
            try
            {
                IPropertyStore store;
                if (dev.OpenPropertyStore(0, out store) == 0 && store != null)
                {
                    PROPERTYKEY key = new PROPERTYKEY
                    {
                        fmtid = new Guid("A45C254E-DF1C-4EFD-8020-67D146A850E0"),
                        pid = 14
                    };
                    PROPVARIANT val;
                    if (store.GetValue(ref key, out val) == 0)
                    {
                        string name = val.pwszVal != IntPtr.Zero ? Marshal.PtrToStringUni(val.pwszVal) : "";
                        PropVariantClear(ref val);
                        Marshal.ReleaseComObject(store);
                        return name ?? "";
                    }
                    Marshal.ReleaseComObject(store);
                }
            }
            catch { }
            return "AudioEndpoint";
        }

        private static string EscapeJson(string s)
        {
            if (string.IsNullOrEmpty(s)) return "";
            return s.Replace("\\", "\\\\").Replace("\"", "\\\"").Replace("\r", "").Replace("\n", " ").Replace("\t", " ");
        }

        [DllImport("ole32.dll")]
        private static extern int PropVariantClear(ref PROPVARIANT pvar);

        [StructLayout(LayoutKind.Sequential)]
        struct PROPERTYKEY
        {
            public Guid fmtid;
            public uint pid;
        }

        [StructLayout(LayoutKind.Sequential)]
        struct PROPVARIANT
        {
            public ushort vt;
            public ushort wReserved1;
            public ushort wReserved2;
            public ushort wReserved3;
            public IntPtr pwszVal;
            public IntPtr padding;
        }

        [StructLayout(LayoutKind.Sequential)]
        struct RAWINPUTDEVICE
        {
            public ushort usUsagePage;
            public ushort usUsage;
            public uint dwFlags;
            public IntPtr hwndTarget;
        }

        [StructLayout(LayoutKind.Sequential)]
        struct RAWINPUTHEADER
        {
            public uint dwType;
            public uint dwSize;
            public IntPtr hDevice;
            public IntPtr wParam;
        }

        [StructLayout(LayoutKind.Sequential)]
        struct RAWKEYBOARD
        {
            public ushort MakeCode;
            public ushort Flags;
            public ushort Reserved;
            public ushort VKey;
            public uint Message;
            public uint ExtraInformation;
        }

        [StructLayout(LayoutKind.Sequential)]
        struct AUDIO_VOLUME_NOTIFICATION_DATA
        {
            public Guid guidEventContext;
            [MarshalAs(UnmanagedType.Bool)]
            public bool bMuted;
            public float fMasterVolume;
            public uint nChannels;
        }

        class VolumeCallback : IAudioEndpointVolumeCallback
        {
            public int OnNotify(IntPtr pNotifyData)
            {
                try
                {
                    AUDIO_VOLUME_NOTIFICATION_DATA data = (AUDIO_VOLUME_NOTIFICATION_DATA)Marshal.PtrToStructure(pNotifyData, typeof(AUDIO_VOLUME_NOTIFICATION_DATA));
                    HandleVolumeNotify(data.guidEventContext, data.bMuted, data.fMasterVolume);
                }
                catch { }
                return 0;
            }
        }

        class NotificationClient : IMMNotificationClient
        {
            public void OnDeviceStateChanged(string deviceId, int newState) { }
            public void OnDeviceAdded(string pwstrDeviceId) { }
            public void OnDeviceRemoved(string deviceId) { }
            public void OnDefaultDeviceChanged(int flow, int role, string pwstrDefaultDeviceId)
            {
                if (flow == 0 && role == 1)
                {
                    HandleDefaultDeviceChanged();
                }
            }
            public void OnPropertyValueChanged(string pwstrDeviceId, PROPERTYKEY key) { }
        }

        [ComImport, Guid("BCDE0395-E52F-467C-8E3D-C4579291692E")]
        class MMDeviceEnumerator { }

        [Guid("A95664D2-9614-4F35-A746-DE8DB63617E6"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
        interface IMMDeviceEnumerator
        {
            int EnumAudioEndpoints(int dataFlow, int dwStateMask, out IntPtr ppDevices);
            int GetDefaultAudioEndpoint(int dataFlow, int role, out IMMDevice ppDevice);
            int GetDevice(string pwstrId, out IMMDevice ppDevice);
            int RegisterEndpointNotificationCallback(IMMNotificationClient pClient);
            int UnregisterEndpointNotificationCallback(IMMNotificationClient pClient);
        }

        [Guid("7991EEC9-7E89-4D85-8390-6C703CEC60C0"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
        interface IMMNotificationClient
        {
            void OnDeviceStateChanged([MarshalAs(UnmanagedType.LPWStr)] string deviceId, int newState);
            void OnDeviceAdded([MarshalAs(UnmanagedType.LPWStr)] string pwstrDeviceId);
            void OnDeviceRemoved([MarshalAs(UnmanagedType.LPWStr)] string deviceId);
            void OnDefaultDeviceChanged(int flow, int role, [MarshalAs(UnmanagedType.LPWStr)] string pwstrDefaultDeviceId);
            void OnPropertyValueChanged([MarshalAs(UnmanagedType.LPWStr)] string pwstrDeviceId, PROPERTYKEY key);
        }

        [Guid("D666063F-1587-4E43-81F1-B948E807363F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
        interface IMMDevice
        {
            int Activate(ref Guid iid, int dwClsCtx, IntPtr pActivationParams, [MarshalAs(UnmanagedType.IUnknown)] out object ppInterface);
            int OpenPropertyStore(int stgmAccess, out IPropertyStore ppProperties);
            int GetId([MarshalAs(UnmanagedType.LPWStr)] out string ppstrId);
            int GetState(out int pdwState);
        }

        [Guid("886d8eeb-8cf2-4446-8d02-cdba1dbdcf99"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
        interface IPropertyStore
        {
            int GetCount(out uint cProps);
            int GetAt(uint iProp, out PROPERTYKEY pkey);
            int GetValue(ref PROPERTYKEY key, out PROPVARIANT pv);
            int SetValue(ref PROPERTYKEY key, ref PROPVARIANT propvar);
            int Commit();
        }

        [Guid("5CDF2C82-841E-4546-9722-0CF74078229A"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
        interface IAudioEndpointVolume
        {
            int RegisterControlChangeNotify(IAudioEndpointVolumeCallback pNotify);
            int UnregisterControlChangeNotify(IAudioEndpointVolumeCallback pNotify);
            int GetChannelCount(out uint pnChannelCount);
            int SetMasterVolumeLevel(float fLevelDB, Guid pguidEventContext);
            int SetMasterVolumeLevelScalar(float fLevel, Guid pguidEventContext);
            int GetMasterVolumeLevel(out float pfLevelDB);
            int GetMasterVolumeLevelScalar(out float pfLevel);
            int SetChannelVolumeLevel(uint nChannel, float fLevelDB, Guid pguidEventContext);
            int SetChannelVolumeLevelScalar(uint nChannel, float fLevel, Guid pguidEventContext);
            int GetChannelVolumeLevel(uint nChannel, out float pfLevelDB);
            int GetChannelVolumeLevelScalar(uint nChannel, out float pfLevel);
            int SetMute([MarshalAs(UnmanagedType.Bool)] bool bMute, Guid pguidEventContext);
            int GetMute([MarshalAs(UnmanagedType.Bool)] out bool pbMute);
        }

        [Guid("657804FA-D6AD-4496-8A60-352752AF4F89"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
        interface IAudioEndpointVolumeCallback
        {
            [PreserveSig]
            int OnNotify(IntPtr pNotifyData);
        }

        [Guid("77AA99A0-1BD6-484F-8B70-4C523D91D7D1"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
        interface IAudioSessionManager2
        {
            int GetAudioSessionControl(IntPtr AudioSessionGuid, uint StreamFlags, out IntPtr SessionControl);
            int GetSimpleAudioVolume(IntPtr AudioSessionGuid, uint StreamFlags, out IntPtr AudioVolume);
            int GetSessionEnumerator(out IAudioSessionEnumerator SessionEnum);
        }

        [Guid("E2F5BB11-0570-40CA-ACDD-3AA01277DEE8"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
        interface IAudioSessionEnumerator
        {
            int GetCount(out int SessionCount);
            int GetSession(int SessionCount, out IAudioSessionControl Session);
        }

        [Guid("F4B1A599-7266-4319-A8CA-E70ACB11E8CD"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
        interface IAudioSessionControl
        {
            int GetState(out int pRetVal);
            int GetDisplayName([MarshalAs(UnmanagedType.LPWStr)] out string pRetVal);
            int SetDisplayName([MarshalAs(UnmanagedType.LPWStr)] string Value, Guid EventContext);
            int GetIconPath([MarshalAs(UnmanagedType.LPWStr)] out string pRetVal);
            int SetIconPath([MarshalAs(UnmanagedType.LPWStr)] string Value, Guid EventContext);
            int GetGroupingParam(out Guid pRetVal);
            int SetGroupingParam(Guid Override, Guid EventContext);
            int RegisterAudioSessionNotification(IntPtr NewNotifications);
            int UnregisterAudioSessionNotification(IntPtr NewNotifications);
        }

        [Guid("bfb7ff88-7239-4fc9-8fa2-07c950be9c6d"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
        interface IAudioSessionControl2 : IAudioSessionControl
        {
            new int GetState(out int pRetVal);
            new int GetDisplayName([MarshalAs(UnmanagedType.LPWStr)] out string pRetVal);
            new int SetDisplayName([MarshalAs(UnmanagedType.LPWStr)] string Value, Guid EventContext);
            new int GetIconPath([MarshalAs(UnmanagedType.LPWStr)] out string pRetVal);
            new int SetIconPath([MarshalAs(UnmanagedType.LPWStr)] string Value, Guid EventContext);
            new int GetGroupingParam(out Guid pRetVal);
            new int SetGroupingParam(Guid Override, Guid EventContext);
            new int RegisterAudioSessionNotification(IntPtr NewNotifications);
            new int UnregisterAudioSessionNotification(IntPtr NewNotifications);
            int GetSessionIdentifier([MarshalAs(UnmanagedType.LPWStr)] out string pRetVal);
            int GetSessionInstanceIdentifier([MarshalAs(UnmanagedType.LPWStr)] out string pRetVal);
            int GetProcessId(out uint pRetVal);
            int IsSystemSoundsSession();
            int SetDuckingPreference(bool optOut);
        }
    }
}
