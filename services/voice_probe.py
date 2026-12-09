# -*- coding: utf-8 -*-
"""
Windows Voice Stack & Audio Real-Time Probe (Industrial High-Precision Edition)
Kernel32 Toolhelp32 Snapshot + User32 GetLastInputInfo + CapabilityAccessManager
Zero-WMI, Zero-PowerShell, Execution latency < 25ms.

Probes:
- idle_seconds: Physical keyboard/mouse idle time
- desktop_locked: True if screen is locked (Win+L / screensaver / UAC secure desktop)
- mic_active: True if Voice Typing microphone session is actively recording
- seconds_since_voice: Seconds elapsed since Voice Typing microphone session ended
- text_input: running, pid, threads, cpu_core_pct
- audiodg: running, pid, threads, cpu_core_pct
"""

import os
import sys
import json
import time
import winreg
import datetime
import ctypes
import ctypes.wintypes

TH32CS_SNAPPROCESS = 0x00000002
PROCESS_QUERY_LIMITED_INFORMATION = 0x1000

class LASTINPUTINFO(ctypes.Structure):
    _fields_ = [
        ("cbSize", ctypes.c_uint),
        ("dwTime", ctypes.c_uint),
    ]

class PROCESSENTRY32(ctypes.Structure):
    _fields_ = [
        ('dwSize', ctypes.wintypes.DWORD),
        ('cntUsage', ctypes.wintypes.DWORD),
        ('th32ProcessID', ctypes.wintypes.DWORD),
        ('th32DefaultHeapID', ctypes.c_size_t),
        ('th32ModuleID', ctypes.wintypes.DWORD),
        ('cntThreads', ctypes.wintypes.DWORD),
        ('th32ParentProcessID', ctypes.wintypes.DWORD),
        ('pcPriClassBase', ctypes.c_long),
        ('dwFlags', ctypes.wintypes.DWORD),
        ('szExeFile', ctypes.c_char * 260)
    ]

class FILETIME(ctypes.Structure):
    _fields_ = [
        ('dwLowDateTime', ctypes.wintypes.DWORD),
        ('dwHighDateTime', ctypes.wintypes.DWORD)
    ]

def get_idle_seconds():
    try:
        info = LASTINPUTINFO()
        info.cbSize = ctypes.sizeof(LASTINPUTINFO)
        if ctypes.windll.user32.GetLastInputInfo(ctypes.byref(info)):
            millis = ctypes.windll.kernel32.GetTickCount() - info.dwTime
            return max(0, millis // 1000)
    except Exception:
        pass
    return 0

def get_desktop_locked():
    try:
        # DESKTOP_SWITCHDESKTOP = 0x0100
        hDesk = ctypes.windll.user32.OpenInputDesktop(0, False, 0x0100)
        if hDesk:
            ctypes.windll.user32.CloseDesktop(hDesk)
            return False
        return True
    except Exception:
        return False

def get_voice_mic_state():
    """
    Directly query Windows CapabilityAccessManager ConsentStore for Windows.Client.CBS (Voice Typing).
    Query latency: ~0.1ms.
    """
    key_path = r'Software\Microsoft\Windows\CurrentVersion\CapabilityAccessManager\ConsentStore\microphone\MicrosoftWindows.Client.CBS_cw5n1h2txyewy'
    try:
        with winreg.OpenKey(winreg.HKEY_CURRENT_USER, key_path) as k:
            start_ft, _ = winreg.QueryValueEx(k, 'LastUsedTimeStart')
            stop_ft, _ = winreg.QueryValueEx(k, 'LastUsedTimeStop')
            epoch = datetime.datetime(1601, 1, 1, tzinfo=datetime.timezone.utc)
            now_utc = datetime.datetime.now(datetime.timezone.utc)

            is_active = (stop_ft == 0) or (start_ft > stop_ft)
            if is_active:
                sec_since = 0
            else:
                stop_dt = epoch + datetime.timedelta(microseconds=stop_ft // 10)
                sec_since = max(0, int((now_utc - stop_dt).total_seconds()))
            return {
                "mic_active": is_active,
                "seconds_since_voice": sec_since
            }
    except Exception:
        return {
            "mic_active": False,
            "seconds_since_voice": 999999
        }

def get_process_raw_cpu_time(pid):
    if not pid:
        return None
    h = ctypes.windll.kernel32.OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, False, pid)
    if not h:
        return None
    c = FILETIME(); e = FILETIME(); k = FILETIME(); u = FILETIME()
    ok = ctypes.windll.kernel32.GetProcessTimes(h, ctypes.byref(c), ctypes.byref(e), ctypes.byref(k), ctypes.byref(u))
    ctypes.windll.kernel32.CloseHandle(h)
    if not ok:
        return None
    k_time = (k.dwHighDateTime << 32) + k.dwLowDateTime
    u_time = (u.dwHighDateTime << 32) + u.dwLowDateTime
    return k_time + u_time

def load_and_update_cache(text_pid, audio_pid, text_raw_time, audio_raw_time):
    cache_path = os.path.join(os.path.dirname(__file__), '.voice_probe_cache.json')
    now = time.time()
    cache = {}
    try:
        if os.path.exists(cache_path):
            with open(cache_path, 'r', encoding='utf-8') as f:
                cache = json.load(f)
    except Exception:
        cache = {}

    text_cpu_pct = 0.0
    audio_cpu_pct = 0.0

    prev_time = cache.get("timestamp", 0)
    delta_sec = now - prev_time

    # Only calculate if delta is between 0.5s and 60s and PID matches
    if 0.5 <= delta_sec <= 60:
        if text_pid and text_pid == cache.get("text_pid") and text_raw_time is not None:
            prev_raw = cache.get("text_raw", 0)
            if text_raw_time >= prev_raw:
                # 10,000,000 FILETIME units per second; 100% means 1 full core
                text_cpu_pct = round(((text_raw_time - prev_raw) / (delta_sec * 10_000_000.0)) * 100.0, 1)

        if audio_pid and audio_pid == cache.get("audio_pid") and audio_raw_time is not None:
            prev_raw = cache.get("audio_raw", 0)
            if audio_raw_time >= prev_raw:
                audio_cpu_pct = round(((audio_raw_time - prev_raw) / (delta_sec * 10_000_000.0)) * 100.0, 1)

    new_cache = {
        "timestamp": now,
        "text_pid": text_pid,
        "text_raw": text_raw_time,
        "audio_pid": audio_pid,
        "audio_raw": audio_raw_time
    }
    try:
        with open(cache_path, 'w', encoding='utf-8') as f:
            json.dump(new_cache, f)
    except Exception:
        pass

    return text_cpu_pct, audio_cpu_pct

def probe():
    idle_sec = get_idle_seconds()
    desktop_locked = get_desktop_locked()
    voice_mic = get_voice_mic_state()

    text_input = {"running": False, "pid": 0, "threads": 0, "cpu_core_pct": 0.0}
    audiodg = {"running": False, "pid": 0, "threads": 0, "cpu_core_pct": 0.0}

    hSnap = ctypes.windll.kernel32.CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0)
    if hSnap != -1:
        pe = PROCESSENTRY32()
        pe.dwSize = ctypes.sizeof(PROCESSENTRY32)
        if ctypes.windll.kernel32.Process32First(hSnap, ctypes.byref(pe)):
            while True:
                exe = pe.szExeFile.decode('gbk', errors='ignore').lower()
                if exe == 'textinputhost.exe':
                    text_input["running"] = True
                    text_input["pid"] = int(pe.th32ProcessID)
                    text_input["threads"] = int(pe.cntThreads)
                elif exe == 'audiodg.exe':
                    audiodg["running"] = True
                    audiodg["pid"] = int(pe.th32ProcessID)
                    audiodg["threads"] = int(pe.cntThreads)
                if not ctypes.windll.kernel32.Process32Next(hSnap, ctypes.byref(pe)):
                    break
        ctypes.windll.kernel32.CloseHandle(hSnap)

    text_raw = get_process_raw_cpu_time(text_input["pid"]) if text_input["running"] else None
    audio_raw = get_process_raw_cpu_time(audiodg["pid"]) if audiodg["running"] else None

    text_cpu, audio_cpu = load_and_update_cache(
        text_input["pid"], audiodg["pid"], text_raw, audio_raw
    )
    text_input["cpu_core_pct"] = text_cpu
    audiodg["cpu_core_pct"] = audio_cpu

    return {
        "idle_seconds": idle_sec,
        "desktop_locked": desktop_locked,
        "mic_active": voice_mic["mic_active"],
        "seconds_since_voice": voice_mic["seconds_since_voice"],
        "text_input": text_input,
        "audiodg": audiodg
    }

if __name__ == "__main__":
    print(json.dumps(probe()))
