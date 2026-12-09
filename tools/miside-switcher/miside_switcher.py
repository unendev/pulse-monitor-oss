#!/usr/bin/env python3
"""
MiSide 模式切换器 (圣诞模式与米塔服装绑定 / 挂机掏掌机开关)
基于官方原版 GameAssembly.dll (VERSION 0.93L) 的精确字节校验与可逆切换。
"""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import shutil
import subprocess
import sys
from pathlib import Path

GAME_DIR = Path(r"E:\Games\Steam\steamapps\common\MiSide")
DLL_PATH = GAME_DIR / "GameAssembly.dll"
BAK_PATH = GAME_DIR / "GameAssembly.dll.original_bak"
SAVE_DIR = Path(os.environ.get("USERPROFILE", r"C:\Users\a1634")) / r"AppData\LocalLow\AIHASTO\MiSideFull\Save"
STATE_FILE = Path(__file__).resolve().parent / "switcher_state.json"

EXPECTED_DLL_SIZE = 22411776
EXPECTED_ORIG_SHA256 = "96346a02014f4e1efad20e7d433b474a8e558fcffcec18b7f15c219ffacf46e5"

# 1. 历史遗留时钟锁死补丁 (IL2CPP GetSystemTimeAsFileTime wrapper, FileOff 0x1198F1, 24B)
CLOCK_OFFSET = 0x1198F1
CLOCK_ORIG = bytes.fromhex("83EC28488D4C2430FF1549ABE400488B4424304883C428C3")
CLOCK_FROZEN = bytes.fromhex("B800E00A86C456DB01C39090909090909090909090909090")

# 2. 禁止 120 秒挂机自动掏掌机玩俄罗斯方块 (GameController::Update+0x26F4, FileOff 0x3F49B4, 6B)
AFK_OFFSET = 0x3F49B4
AFK_ORIG = bytes.fromhex("0F87F2000000")      # 允许挂机掏掌机 (官方原版)
AFK_BLOCKED = bytes.fromhex("E9EA00000090")   # 禁止挂机掏掌机

# 3. 强制圣诞模式开关 (OptionsGame::Holidays+0x189, FileOff 0x400719, 2B)
XMAS_OFFSET = 0x400719
XMAS_ORIG = bytes.fromhex("7526")             # 正常按系统日期 (非 12/29~1/2 即关闭)
XMAS_FORCED = bytes.fromhex("EB76")           # 强制开启圣诞模式

CLOTH_LABELS = {
    "original": "原版常服 (original)",
    "FIIdClSchool": "校服 (FIIdClSchool)",
    "Chirfns": "圣诞服 (Chirfns)",
    "HellVamp": "万圣吸血鬼服 (HellVamp)",
}


def load_state(state_file: Path = STATE_FILE) -> dict:
    if state_file.exists():
        try:
            return json.loads(state_file.read_text(encoding="utf-8"))
        except Exception:
            pass
    return {"normal_cloth": "original", "normal_variant": "0", "normal_custom": ""}


def save_state(state: dict, state_file: Path = STATE_FILE) -> None:
    state_file.write_text(json.dumps(state, ensure_ascii=False, indent=2), encoding="utf-8")


def is_game_running() -> bool:
    try:
        out = subprocess.check_output(
            ["tasklist", "/FI", "IMAGENAME eq MiSideFull.exe", "/NH"],
            text=True,
            errors="ignore",
            creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
        )
        return "MiSideFull.exe" in out
    except Exception:
        return False


def sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as f:
        for chunk in iter(lambda: f.read(1024 * 1024), b""):
            h.update(chunk)
    return h.hexdigest()


def read_cloth_now(save_dir: Path = SAVE_DIR) -> tuple[str, str, str]:
    cloth_file = save_dir / "ClothNow"
    if not cloth_file.exists():
        return ("original", "0", "")
    raw = cloth_file.read_text(encoding="utf-8", errors="ignore").replace("\r\n", "\n").replace("\r", "\n")
    lines = raw.split("\n")
    cloth = lines[0].strip() if len(lines) > 0 and lines[0].strip() else "original"
    variant = lines[1].strip() if len(lines) > 1 and lines[1].strip() else "0"
    custom = lines[2].strip() if len(lines) > 2 else ""
    return (cloth, variant, custom)


def write_cloth_now(cloth: str, variant: str = "0", custom: str = "", save_dir: Path = SAVE_DIR) -> None:
    save_dir.mkdir(parents=True, exist_ok=True)
    # 与游戏 MenuClothes::Click 落盘格式完全一致: "<cloth>\n<variant>\n<custom>\r\n"
    payload = f"{cloth}\n{variant}\n{custom}\r\n".encode("utf-8")
    (save_dir / "ClothNow").write_bytes(payload)


def ensure_cloth_unlocked(cloth_id: str, save_dir: Path = SAVE_DIR) -> None:
    if cloth_id == "original":
        return
    clothes_file = save_dir / "Clothes"
    existing: list[str] = []
    if clothes_file.exists():
        raw = clothes_file.read_text(encoding="utf-8", errors="ignore").replace("\r\n", "\n").replace("\r", "\n")
        existing = [ln.strip() for ln in raw.split("\n") if ln.strip()]
    if cloth_id not in existing:
        existing.append(cloth_id)
        clothes_file.write_bytes(("\n".join(existing) + "\r\n").encode("utf-8"))


def inspect_dll(dll_path: Path = DLL_PATH) -> dict:
    if not dll_path.exists():
        raise FileNotFoundError(f"找不到目标文件: {dll_path}")
    size = dll_path.stat().st_size
    if size != EXPECTED_DLL_SIZE:
        raise ValueError(
            f"GameAssembly.dll 大小不匹配 ({size} != {EXPECTED_DLL_SIZE})，"
            "游戏可能已更新，已中止操作以防止破坏文件。"
        )
    data = dll_path.read_bytes()

    clock_b = data[CLOCK_OFFSET : CLOCK_OFFSET + len(CLOCK_ORIG)]
    afk_b = data[AFK_OFFSET : AFK_OFFSET + len(AFK_ORIG)]
    xmas_b = data[XMAS_OFFSET : XMAS_OFFSET + len(XMAS_ORIG)]

    if clock_b == CLOCK_ORIG:
        clock_state = "normal"
    elif clock_b == CLOCK_FROZEN:
        clock_state = "frozen_2024_12_25"
    else:
        raise ValueError(f"时钟偏移 0x{CLOCK_OFFSET:X} 字节异常 ({clock_b.hex()})，拒绝操作。")

    if afk_b == AFK_ORIG:
        afk_blocked = False
    elif afk_b == AFK_BLOCKED:
        afk_blocked = True
    else:
        raise ValueError(f"挂机偏移 0x{AFK_OFFSET:X} 字节异常 ({afk_b.hex()})，拒绝操作。")

    if xmas_b == XMAS_ORIG:
        xmas_forced = False
    elif xmas_b == XMAS_FORCED:
        xmas_forced = True
    else:
        raise ValueError(f"圣诞偏移 0x{XMAS_OFFSET:X} 字节异常 ({xmas_b.hex()})，拒绝操作。")

    return {
        "clock_state": clock_state,
        "anti_afk": afk_blocked,
        "christmas": xmas_forced,
    }


def apply_changes(
    christmas: bool | None = None,
    anti_afk: bool | None = None,
    normal_cloth: str | None = None,
    sync_mita_cloth: bool = True,
    dll_path: Path = DLL_PATH,
    save_dir: Path = SAVE_DIR,
    state_file: Path = STATE_FILE,
    skip_process_check: bool = False,
) -> dict:
    if not skip_process_check and is_game_running():
        raise RuntimeError("检测到 MiSideFull.exe 正在运行。请先关闭游戏，再执行切换。")

    current = inspect_dll(dll_path)
    state = load_state(state_file)
    if normal_cloth:
        state["normal_cloth"] = normal_cloth
        state["normal_variant"] = "0"
        state["normal_custom"] = ""
        save_state(state, state_file)

    target_xmas = current["christmas"] if christmas is None else christmas
    target_afk = current["anti_afk"] if anti_afk is None else anti_afk

    buf = bytearray(dll_path.read_bytes())
    # 始终清理遗留的 2024-12-25 全局时钟冻结补丁，恢复真实挂钟与截图时间
    buf[CLOCK_OFFSET : CLOCK_OFFSET + len(CLOCK_ORIG)] = CLOCK_ORIG
    buf[AFK_OFFSET : AFK_OFFSET + len(AFK_ORIG)] = AFK_BLOCKED if target_afk else AFK_ORIG
    buf[XMAS_OFFSET : XMAS_OFFSET + len(XMAS_ORIG)] = XMAS_FORCED if target_xmas else XMAS_ORIG

    tmp_path = dll_path.with_suffix(".dll.switcher_tmp")
    tmp_path.write_bytes(buf)
    os.replace(tmp_path, dll_path)

    if sync_mita_cloth and christmas is not None:
        cur_cloth, cur_var, cur_custom = read_cloth_now(save_dir)
        if target_xmas:
            # 切到圣诞前，如果当前穿着非圣诞日常服，自动记住它
            if cur_cloth != "Chirfns":
                state["normal_cloth"] = cur_cloth
                state["normal_variant"] = cur_var
                state["normal_custom"] = cur_custom
                save_state(state, state_file)
            ensure_cloth_unlocked("Chirfns", save_dir)
            write_cloth_now("Chirfns", "0", "", save_dir)
        else:
            # 关闭圣诞时，自动切换回记录的日常服装（默认原版常服 original）
            target_cloth = normal_cloth or state.get("normal_cloth") or "original"
            if target_cloth == "Chirfns":
                target_cloth = "original"
            target_var = "0" if normal_cloth else state.get("normal_variant", "0")
            target_custom = "" if normal_cloth else state.get("normal_custom", "")
            ensure_cloth_unlocked(target_cloth, save_dir)
            write_cloth_now(target_cloth, target_var, target_custom, save_dir)

    return get_full_status(dll_path, save_dir, state_file)


def get_full_status(
    dll_path: Path = DLL_PATH,
    save_dir: Path = SAVE_DIR,
    state_file: Path = STATE_FILE,
) -> dict:
    dll_info = inspect_dll(dll_path)
    cloth, variant, _ = read_cloth_now(save_dir)
    state = load_state(state_file)
    return {
        **dll_info,
        "cloth_now": cloth,
        "cloth_variant": variant,
        "normal_cloth": state.get("normal_cloth", "original"),
        "game_running": is_game_running(),
    }


def print_status(st: dict) -> None:
    cloth_name = CLOTH_LABELS.get(st["cloth_now"], st["cloth_now"])
    normal_name = CLOTH_LABELS.get(st["normal_cloth"], st["normal_cloth"])
    print("=" * 52)
    print("  MiSide 模式切换器 (VERSION 0.93L)")
    print("=" * 52)
    print(f"  游戏运行状态   : {'运行中 (切换前请先关闭游戏)' if st['game_running'] else '未运行 (可安全切换)'}")
    print(f"  圣诞模式(场景) : {'开启 (强制激活)' if st['christmas'] else '关闭 (按真实日期)'}")
    print(f"  米塔当前服装   : {cloth_name}")
    print(f"  日常默认服装   : {normal_name}")
    print(f"  禁止挂机掏掌机 : {'开启 (永不掏掌机)' if st['anti_afk'] else '关闭 (原版 120 秒掏掌机)'}")
    print(f"  游戏时钟状态   : {'正常真实时间' if st['clock_state'] == 'normal' else '异常 (遗留 2024-12-25 冻结补丁，切换时将自动修复)'}")
    print("=" * 52)


def interactive_menu() -> int:
    while True:
        try:
            st = get_full_status()
        except Exception as e:
            print(f"\n[错误] {e}")
            return 1

        print()
        print_status(st)
        print("  [1] 切换 圣诞模式 + 米塔服装 (当前: %s)" % ("开启 -> 关闭" if st["christmas"] else "关闭 -> 开启"))
        print("  [2] 切换 禁止挂机掏掌机     (当前: %s)" % ("开启 -> 解除" if st["anti_afk"] else "解除 -> 开启"))
        print("  [3] 设定 非圣诞时的米塔常服 (在 原版常服 / 校服 间切换)")
        print("  [4] 一键切换为【完全日常原版】(关圣诞 + 米塔换日常服 + 解除挂机禁止)")
        print("  [0] 退出")
        choice = input("\n请输入选项编号并回车: ").strip()

        if choice == "0":
            return 0
        try:
            if choice == "1":
                new_st = apply_changes(christmas=not st["christmas"])
                print("\n[完成] 已切换圣诞模式与米塔服装。")
                print_status(new_st)
            elif choice == "2":
                new_st = apply_changes(anti_afk=not st["anti_afk"])
                print("\n[完成] 已切换挂机掏掌机开关。")
                print_status(new_st)
            elif choice == "3":
                next_cloth = "FIIdClSchool" if st["normal_cloth"] == "original" else "original"
                state = load_state()
                state["normal_cloth"] = next_cloth
                state["normal_variant"] = "0"
                state["normal_custom"] = ""
                save_state(state)
                print(f"\n[完成] 非圣诞日常服装已设为: {CLOTH_LABELS.get(next_cloth, next_cloth)}")
                if not st["christmas"] and not st["game_running"]:
                    ensure_cloth_unlocked(next_cloth)
                    write_cloth_now(next_cloth, "0", "")
                    print("[同步] 当前处于非圣诞模式，已立即同步米塔服装。")
            elif choice == "4":
                new_st = apply_changes(christmas=False, anti_afk=False)
                print("\n[完成] 已恢复完全日常原版状态（时钟冻结补丁已清除）。")
                print_status(new_st)
            else:
                print("\n无效选项，请重新输入。")
        except Exception as e:
            print(f"\n[操作中止] {e}")


def main() -> int:
    parser = argparse.ArgumentParser(description="MiSide 圣诞模式(含米塔服装联动)与挂机开关切换器")
    sub = parser.add_subparsers(dest="cmd")

    sub.add_parser("status", help="查看当前状态")
    p_apply = sub.add_parser("apply", help="应用指定开关状态")
    p_apply.add_argument("--christmas", choices=["on", "off"], help="圣诞模式(含米塔圣诞服联动)")
    p_apply.add_argument("--anti-afk", choices=["on", "off"], dest="anti_afk", help="禁止挂机掏掌机")
    p_apply.add_argument("--normal-cloth", choices=["original", "FIIdClSchool"], help="关闭圣诞时米塔切换的日常服")
    p_apply.add_argument("--no-cloth-sync", action="store_true", help="仅切换场景圣诞模式，不改动米塔服装")

    args = parser.parse_args()

    if not args.cmd:
        return interactive_menu()

    try:
        if args.cmd == "status":
            print_status(get_full_status())
            return 0
        if args.cmd == "apply":
            xmas = None if args.christmas is None else (args.christmas == "on")
            afk = None if args.anti_afk is None else (args.anti_afk == "on")
            st = apply_changes(
                christmas=xmas,
                anti_afk=afk,
                normal_cloth=args.normal_cloth,
                sync_mita_cloth=not args.no_cloth_sync,
            )
            print("[完成] 状态已更新：")
            print_status(st)
            return 0
    except Exception as e:
        print(f"[错误] {e}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
