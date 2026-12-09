#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
MiSide 全天候放养防挂机掏手机守护程序 (MiSide Anti-AFK Free-Roaming Sentinel v3.0)

核心契约:
1. 彻底解除前台窗口限制: 只要 MiSideFull.exe 处于运行状态，无论用户 Alt+Tab 切到任何窗口
   (刷网页、看视频、打字聊天)，后台始终不间断保活，主角 100% 永不掏掌机。
2. 绝对零打扰: 彻底剔除所有键盘按键 (零 Shift / 零 Ctrl)，在前台打字、中文拼音完全不受干扰。
3. 净位移为 0: 仅采用 1 像素相对位移 (+1px 并在 10ms 后 -1px)，系统底层鼠标实际净位移恒等于 0，
   人眼与 60fps 录屏、前台鼠标操作完全无感。
4. 消息队列双重投递: 通过 Windows 桌面站 + PostMessage(WM_MOUSEMOVE) 直达 MiSide 游戏窗体。
"""

import ctypes
import os
import sys
import time
from ctypes import wintypes

if sys.platform == 'win32':
    try:
        sys.stdout.reconfigure(encoding='utf-8', errors='replace')
    except Exception:
        pass

user32 = ctypes.windll.user32
kernel32 = ctypes.windll.kernel32

MOUSEEVENTF_MOVE = 0x0001
WM_MOUSEMOVE = 0x0200
INTERVAL_SECONDS = 10

def attach_to_interactive_desktop():
    try:
        hwinsta = user32.OpenWindowStationW('winsta0', False, 0x0000037F)
        if hwinsta:
            user32.SetProcessWindowStation(hwinsta)
        hdesk = user32.OpenDesktopW('default', 0, False, 0x01FF)
        if hdesk:
            user32.SetThreadDesktop(hdesk)
    except Exception:
        pass

def find_miside_info():
    """扫描系统，查找 MiSideFull.exe 的 PID 与 主窗口 HWND"""
    WNDENUMPROC = ctypes.WINFUNCTYPE(ctypes.c_bool, wintypes.HWND, wintypes.LPARAM)
    target_pid = 0
    target_hwnd = 0

    # 1. 查找进程
    import subprocess
    try:
        out = subprocess.check_output('tasklist /FI "IMAGENAME eq MiSideFull.exe" /FO CSV /NH', shell=True).decode('gbk', errors='ignore')
        for line in out.strip().splitlines():
            parts = [p.strip(' "') for p in line.split('","')]
            if len(parts) >= 2 and parts[0].lower() == "misidefull.exe":
                target_pid = int(parts[1])
                break
    except Exception:
        pass

    if not target_pid:
        return 0, 0

    # 2. 查找主窗口 HWND
    def enum_cb(h, _):
        nonlocal target_hwnd
        p = wintypes.DWORD()
        user32.GetWindowThreadProcessId(h, ctypes.byref(p))
        if p.value == target_pid and user32.IsWindowVisible(h):
            buf = ctypes.create_unicode_buffer(260)
            user32.GetWindowTextW(h, buf, 260)
            if "miside" in buf.value.lower() or target_hwnd == 0:
                target_hwnd = h
        return True

    user32.EnumWindows(WNDENUMPROC(enum_cb), 0)
    return target_pid, target_hwnd

def trigger_ambient_keepalive(hwnd):
    # 1. 系统级净零相对微位移 (+1px -> 10ms -> -1px)
    user32.mouse_event(MOUSEEVENTF_MOVE, 1, 0, 0, 0)
    time.sleep(0.010)
    user32.mouse_event(MOUSEEVENTF_MOVE, -1, 0, 0, 0)

    # 2. 窗口消息直投 (针对后台非聚焦窗口的 WM_MOUSEMOVE 刺激)
    if hwnd:
        try:
            user32.PostMessageW(hwnd, WM_MOUSEMOVE, 0, 0)
        except Exception:
            pass

def main():
    attach_to_interactive_desktop()

    print("=" * 64, flush=True)
    print("MiSide 全天候放养防挂机守护程序 (Sentinel v3.0 放养版)", flush=True)
    print("=" * 64, flush=True)
    print(f"心跳周期: 每 {INTERVAL_SECONDS} 秒触发一次", flush=True)
    print("工作模式: 无论 Alt+Tab 切到任何窗口，后台持续保活", flush=True)
    print("安全保障: 零键盘按键，不干扰打字；0 像素净位移鼠标微震", flush=True)
    print("操作提示: 按 Ctrl+C 可随时退出本程序", flush=True)
    print("-" * 64, flush=True)

    pulse_count = 0
    was_running = False

    while True:
        try:
            attach_to_interactive_desktop()
            pid, hwnd = find_miside_info()

            if pid:
                if not was_running:
                    print(f"[{time.strftime('%H:%M:%S')}] 锁定 MiSide 实例 (PID: {pid}, HWND: {hwnd})，放养保活已全时激活", flush=True)
                    was_running = True

                trigger_ambient_keepalive(hwnd)
                pulse_count += 1
                print(f"[{time.strftime('%H:%M:%S')}] [心跳 #{pulse_count}] 全天候保活中 (timeAFK 持续归零，当前窗口不受限)", flush=True)
            else:
                if was_running:
                    print(f"[{time.strftime('%H:%M:%S')}] MiSide 游戏已退出，等待下次启动...", flush=True)
                    was_running = False
                else:
                    print(f"[{time.strftime('%H:%M:%S')}] [待命] 正在等待 MiSideFull.exe 启动...", flush=True)

            time.sleep(INTERVAL_SECONDS)
        except KeyboardInterrupt:
            print("\n已收到终止信号，保活守护程序已正常退出。", flush=True)
            break
        except Exception as e:
            print(f"[{time.strftime('%H:%M:%S')}] 异常: {e}", flush=True)
            time.sleep(INTERVAL_SECONDS)

if __name__ == '__main__':
    main()
