# -*- coding: utf-8 -*-
"""
Host System Real-time Metrics & User Idle Probe (Zero-Mock Physical Hardware Inspector)
1. 真实物理键鼠空闲时间 (User32 GetLastInputInfo)
2. 真实 GPU 核心与显存占用率 (nvidia-smi / 显卡驱动流)
"""

import sys
import json
import ctypes
import subprocess

class LASTINPUTINFO(ctypes.Structure):
    _fields_ = [
        ("cbSize", ctypes.c_uint),
        ("dwTime", ctypes.c_uint),
    ]

def get_idle_seconds():
    """获取用户最后一次物理键鼠交互距离现在的秒数"""
    try:
        info = LASTINPUTINFO()
        info.cbSize = ctypes.sizeof(LASTINPUTINFO)
        if ctypes.windll.user32.GetLastInputInfo(ctypes.byref(info)):
            millis = ctypes.windll.kernel32.GetTickCount() - info.dwTime
            return max(0, millis // 1000)
    except Exception:
        pass
    return 0

def get_gpu_utilization():
    """获取 NVIDIA 独立显卡实时核心使用率 (%)"""
    try:
        out = subprocess.check_output(
            ["nvidia-smi", "--query-gpu=utilization.gpu", "--format=csv,noheader,nounits"],
            timeout=1.5,
            creationflags=0x08000000  # CREATE_NO_WINDOW
        ).decode().strip()
        first_line = out.split("\n")[0].strip()
        return int(first_line)
    except Exception:
        return 0

def probe():
    return {
        "idle_seconds": get_idle_seconds(),
        "gpu_utilization": get_gpu_utilization()
    }

if __name__ == "__main__":
    print(json.dumps(probe()))
