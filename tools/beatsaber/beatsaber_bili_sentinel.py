#!/usr/bin/env python3
"""
Beat Saber Auto-Ingest & Bilibili Upload Sentinel
Automatically extracts Quest 3 Beat Saber workout recordings via ADB,
generates covers, publishes them to Bilibili, and maintains a local ledger.
"""

import os
import sys
import json
import base64
import math
import struct
import subprocess
import argparse
from datetime import datetime
import requests

PULSE_ROOT = r'd:\Study\Vue-\pulse-monitor'
COOKIE_PATH = os.path.join(PULSE_ROOT, 'data', 'bilibili_cookies.json')
LEDGER_PATH = os.path.join(PULSE_ROOT, 'data', 'beatsaber_uploaded.json')
LOCAL_VIDEO_DIR = os.path.join(PULSE_ROOT, 'data', 'beatsaber_recordings')

MIN_DURATION_SECONDS = 60.0  # 废稿门禁：低于60秒的片段自动视为开局中断/废稿，绝不上传

def get_video_duration(file_path):
    try:
        res = subprocess.run(
            ['ffprobe', '-v', 'quiet', '-print_format', 'json', '-show_format', file_path],
            stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True
        )
        data = json.loads(res.stdout)
        return float(data['format']['duration'])
    except Exception as e:
        print(f"[Sentinel] ffprobe error: {e}")
        return 0.0

def run_cmd(cmd, check=True):
    res = subprocess.run(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True, shell=True)
    if check and res.returncode != 0:
        raise RuntimeError(f"Command failed ({res.returncode}): {res.stderr.strip()}")
    return res.stdout.strip()

def resolve_song_metadata(dev, video_duration):
    """Match recording duration against RecentlyPlayed.json + CachedSongData.json + Info.dat."""
    try:
        os.makedirs(LOCAL_VIDEO_DIR, exist_ok=True)
        rp_local = os.path.join(LOCAL_VIDEO_DIR, 'RecentlyPlayed.json')
        cs_local = os.path.join(LOCAL_VIDEO_DIR, 'CachedSongData.json')
        subprocess.run(['adb', '-s', dev, 'pull', '/sdcard/ModData/com.beatgames.beatsaber/Configs/RecentlyPlayed.json', rp_local], stdout=subprocess.PIPE, stderr=subprocess.PIPE)
        subprocess.run(['adb', '-s', dev, 'pull', '/sdcard/ModData/com.beatgames.beatsaber/Mods/SongCore/CachedSongData.json', cs_local], stdout=subprocess.PIPE, stderr=subprocess.PIPE)

        if not os.path.exists(rp_local) or not os.path.exists(cs_local):
            return "Beat Saber Cardio", "Community"

        with open(rp_local, 'r', encoding='utf-8', errors='ignore') as f:
            rp = json.load(f)
        with open(cs_local, 'r', encoding='utf-8', errors='ignore') as f:
            cached = json.load(f)

        sha_map = {}
        for path, info in cached.items():
            sha = info.get('sha1', '').upper()
            if sha:
                sha_map[sha] = (path, float(info.get('songDuration', 0) or 0))

        best_match = None
        best_diff = 9999.0
        for item in rp.get('History of played hashes', [])[:25]:
            h = item.replace('custom_level_', '').upper()
            if h in sha_map:
                path, sdur = sha_map[h]
                diff = abs(video_duration - sdur)
                if diff < best_diff and diff <= 20.0:
                    best_diff = diff
                    best_match = path

        if not best_match:
            return "Beat Saber Cardio", "Community"

        # Read Info.dat / info.dat from Quest 3 for exact UTF-8 title & mapper
        for infoname in ('Info.dat', 'info.dat'):
            res = subprocess.run(['adb', '-s', dev, 'shell', 'cat', f'"{best_match}/{infoname}"'], stdout=subprocess.PIPE, stderr=subprocess.PIPE)
            if res.returncode == 0 and res.stdout.strip().startswith(b'{'):
                info_json = json.loads(res.stdout.decode('utf-8', errors='ignore'))
                title = (info_json.get('_songName') or '').strip()
                mapper = (info_json.get('_levelAuthorName') or '').strip()
                if title:
                    return title, mapper

        # Fallback: parse folder name "key (Title - Mapper)"
        import re
        folder = best_match.split('/')[-1]
        m = re.match(r'^[^\(]+\((.+?)\s*-\s*([^\)]+)\)?$', folder)
        if m:
            return m.group(1).strip(), m.group(2).strip()
        return folder, ""
    except Exception as e:
        print(f"[Sentinel] Song metadata resolution warning: {e}")
        return "Beat Saber Cardio", "Community"

def check_adb_device():
    try:
        out = run_cmd("adb devices", check=True)
        lines = [line.strip() for line in out.splitlines() if line.strip() and not line.startswith("List of")]
        for line in lines:
            parts = line.split()
            if len(parts) >= 2 and parts[1] == 'device':
                return parts[0]
        return None
    except Exception as e:
        print(f"ADB check failed: {e}")
        return None

def get_ledger():
    if os.path.exists(LEDGER_PATH):
        try:
            with open(LEDGER_PATH, 'r', encoding='utf-8') as f:
                return json.load(f)
        except Exception:
            pass
    return {"total_days": 0, "records": []}

def save_ledger(ledger):
    os.makedirs(os.path.dirname(LEDGER_PATH), exist_ok=True)
    with open(LEDGER_PATH, 'w', encoding='utf-8') as f:
        json.dump(ledger, f, ensure_ascii=False, indent=2)

def _compute_correspond_path(ts_ms: int) -> str:
    """Encrypt `refresh_{ts_ms}` with Bilibili's official RSA-OAEP-SHA256 public key."""
    from cryptography.hazmat.primitives import hashes, serialization
    from cryptography.hazmat.primitives.asymmetric import padding

    pem = (
        "-----BEGIN PUBLIC KEY-----\n"
        "MIGfMA0GCSqGSIb3DQEBAQUAA4GNADCBiQKBgQDLgd2OAkcGVtoE3ThUREbio0Eg\n"
        "Uc/prcajMKXvkCKFCWhJYJcLkcM2DKKcSeFpD/j6Boy538YXnR6VhcuUJOhH2x71\n"
        "nzPjfdTcqMz7djHum0qSZA0AyCBDABUqCrfNgCiJ00Ra7GmRj+YCK1NJEuewlb40\n"
        "JNrRuoEUXpabUzGB8QIDAQAB\n"
        "-----END PUBLIC KEY-----"
    )
    pub_key = serialization.load_pem_public_key(pem.encode("utf-8"))
    encrypted = pub_key.encrypt(
        f"refresh_{ts_ms}".encode("utf-8"),
        padding.OAEP(
            mgf=padding.MGF1(algorithm=hashes.SHA256()),
            algorithm=hashes.SHA256(),
            label=None,
        ),
    )
    return encrypted.hex()


def ensure_fresh_bilibili_cookies():
    """Check Bilibili cookie status and auto-refresh via official refresh_token when needed."""
    import re
    import time

    if not os.path.exists(COOKIE_PATH):
        raise FileNotFoundError(f"Bilibili cookies file missing: {COOKIE_PATH}")

    with open(COOKIE_PATH, 'r', encoding='utf-8') as f:
        cdata = json.load(f)

    cookies = {c['name']: c['value'] for c in cdata.get('cookie_info', {}).get('cookies', [])}
    csrf = cookies.get('bili_jct', '')
    if not csrf:
        raise ValueError("Missing bili_jct (csrf) in cookies")

    headers = {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36',
        'Referer': 'https://www.bilibili.com/'
    }

    info_res = requests.get(
        'https://passport.bilibili.com/x/passport-login/web/cookie/info',
        params={'csrf': csrf},
        cookies=cookies,
        headers=headers,
        timeout=15
    ).json()

    if info_res.get('code') != 0:
        raise RuntimeError(f"Bilibili session invalid ({info_res.get('code')}): {info_res.get('message')} — please re-login via QR code.")

    info_data = info_res.get('data') or {}
    if not info_data.get('refresh'):
        return cookies, csrf

    old_refresh_token = (cdata.get('token_info') or {}).get('refresh_token', '')
    if not old_refresh_token:
        print("[Sentinel] Cookie refresh recommended by Bilibili, but refresh_token is missing; continuing with current cookies.")
        return cookies, csrf

    ts_ms = int(info_data.get('timestamp') or time.time() * 1000)
    correspond_path = _compute_correspond_path(ts_ms)
    html_res = requests.get(
        f'https://www.bilibili.com/correspond/1/{correspond_path}',
        cookies=cookies,
        headers=headers,
        timeout=15
    )
    m = re.search(r'<div id="1-name">([^<]+)</div>', html_res.text)
    if not m:
        raise RuntimeError("Failed to extract refresh_csrf from Bilibili correspond page.")
    refresh_csrf = m.group(1).strip()

    sess = requests.Session()
    sess.headers.update(headers)
    for k, v in cookies.items():
        sess.cookies.set(k, v, domain='.bilibili.com')

    ref_res = sess.post(
        'https://passport.bilibili.com/x/passport-login/web/cookie/refresh',
        data={
            'csrf': csrf,
            'refresh_csrf': refresh_csrf,
            'source': 'main_web',
            'refresh_token': old_refresh_token
        },
        timeout=15
    ).json()
    if ref_res.get('code') != 0:
        raise RuntimeError(f"Bilibili cookie refresh failed: {ref_res}")

    new_refresh_token = (ref_res.get('data') or {}).get('refresh_token', old_refresh_token)
    new_cookies = dict(cookies)
    for c in sess.cookies:
        if c.name and c.value:
            new_cookies[c.name] = c.value
    new_csrf = new_cookies.get('bili_jct', csrf)

    sess.post(
        'https://passport.bilibili.com/x/passport-login/web/confirm/refresh',
        data={'csrf': new_csrf, 'refresh_token': old_refresh_token},
        timeout=15
    )

    expires = int(time.time()) + 15552000
    existing_map = {c['name']: c for c in cdata.get('cookie_info', {}).get('cookies', []) if 'name' in c}
    for k, v in new_cookies.items():
        if k in existing_map:
            existing_map[k]['value'] = v
            existing_map[k]['expires'] = expires
        else:
            existing_map[k] = {
                'domain': '.bilibili.com',
                'expires': expires,
                'http_only': 1 if k == 'SESSDATA' else 0,
                'name': k,
                'path': '/',
                'secure': 0,
                'value': v
            }
    cdata.setdefault('cookie_info', {})['cookies'] = list(existing_map.values())
    cdata.setdefault('token_info', {})['refresh_token'] = new_refresh_token
    if new_cookies.get('DedeUserID', '').isdigit():
        cdata['token_info']['mid'] = int(new_cookies['DedeUserID'])

    with open(COOKIE_PATH, 'w', encoding='utf-8') as wf:
        json.dump(cdata, wf, ensure_ascii=False, indent=2)

    print("[Sentinel] Bilibili cookies auto-refreshed and persisted.")
    return new_cookies, new_csrf


def upload_to_bilibili(video_path, cover_path, day_num, song_title="Beat Saber Workout", song_mapper=""):
    cookies, csrf = ensure_fresh_bilibili_cookies()

    headers = {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
        'Referer': 'https://member.bilibili.com/platform/upload/video/frame'
    }

    # 1. Cover upload
    cover_url = ""
    if cover_path and os.path.exists(cover_path):
        print(f"[Sentinel] Uploading cover: {cover_path}...")
        with open(cover_path, 'rb') as f:
            cover_b64 = base64.b64encode(f.read()).decode('utf-8')
        cover_payload = {'cover': f'data:image/jpeg;base64,{cover_b64}', 'csrf': csrf}
        try:
            c_res = requests.post('https://member.bilibili.com/x/vu/web/cover/up', data=cover_payload, cookies=cookies, headers=headers).json()
            if c_res.get('code') == 0:
                cover_url = c_res['data']['url']
                print(f"[Sentinel] Cover uploaded: {cover_url}")
        except Exception as e:
            print(f"[Sentinel] Cover upload error: {e}")

    # 2. UPOS preupload
    file_size = os.path.getsize(video_path)
    file_name = os.path.basename(video_path)
    print(f"[Sentinel] Requesting UPOS preupload for {file_name} ({file_size / (1024*1024):.2f} MB)...")

    pre_params = {
        'name': file_name,
        'size': file_size,
        'r': 'upos',
        'profile': 'ugcupos/bup',
        'ssl': '0',
        'version': '2.14.0',
        'build': '2140000',
        'upcdn': 'bda2',
        'probe_version': '20250923'
    }
    pre_res = requests.get('https://member.bilibili.com/preupload', params=pre_params, cookies=cookies, headers=headers).json()
    if not pre_res.get('OK'):
        raise RuntimeError(f"Preupload error: {pre_res}")

    endpoint = pre_res['endpoint']
    upos_uri = pre_res['upos_uri']
    auth = pre_res['auth']
    biz_id = pre_res.get('biz_id', 0)
    chunk_size = pre_res.get('chunk_size', 10485760)

    upos_key = upos_uri.replace('upos://', '')
    bili_filename = upos_key.split('/')[-1].split('.')[0]

    # 3. Init session
    init_url = f"https:{endpoint}/{upos_key}?uploads&output=json"
    upos_headers = {'X-Upos-Auth': auth, 'User-Agent': headers['User-Agent'], 'Referer': headers['Referer']}
    init_res = requests.post(init_url, headers=upos_headers).json()
    if not init_res.get('OK'):
        raise RuntimeError(f"Init upload failed: {init_res}")
    upload_id = init_res['upload_id']

    # 4. Upload chunks
    total_chunks = math.ceil(file_size / chunk_size)
    parts = []
    print(f"[Sentinel] Uploading {total_chunks} chunks to {endpoint}...")

    with open(video_path, 'rb') as vf:
        for part_idx in range(1, total_chunks + 1):
            start = (part_idx - 1) * chunk_size
            end = min(start + chunk_size, file_size)
            chunk_len = end - start
            chunk_data = vf.read(chunk_len)

            put_url = f"https:{endpoint}/{upos_key}?partNumber={part_idx}&uploadId={upload_id}&chunks={total_chunks}&size={chunk_len}&start={start}&end={end}&total={file_size}"
            put_headers = {
                'X-Upos-Auth': auth,
                'Content-Type': 'application/octet-stream',
                'User-Agent': headers['User-Agent'],
                'Referer': headers['Referer']
            }
            res = requests.put(put_url, headers=put_headers, data=chunk_data, timeout=60)
            if res.status_code != 200:
                raise RuntimeError(f"Chunk {part_idx} upload failed with code {res.status_code}")
            parts.append({'partNumber': part_idx, 'eTag': 'etag'})

    # Complete upload
    complete_url = f"https:{endpoint}/{upos_key}?output=json&name={file_name}&profile=ugcupos%2Fbup&uploadId={upload_id}&biz_id={biz_id}"
    comp_headers = {'X-Upos-Auth': auth, 'Content-Type': 'application/json', 'User-Agent': headers['User-Agent'], 'Referer': headers['Referer']}
    requests.post(complete_url, headers=comp_headers, json={'parts': parts})
    print("[Sentinel] UPOS chunks assembled successfully!")

    # 5. Metadata submission
    day_str = f"{day_num:03d}"
    mapper_suffix = f" ({song_mapper})" if song_mapper else ""
    title = f"[Day {day_str}] 节奏光剑有氧体能打卡 | {song_title}{mapper_suffix}"
    desc = (
        "你说的对，但世界卫生组织建议成年人每周至少进行150分钟中等强度有氧运动。\n\n"
        "我反正每天都要打半小时，录屏由本地 Agent 自动提取、切片并静默上传。不求流量与关注，纯属给自己的心肺与体能留个物理物证。\n\n"
        f"【今日打卡曲目】{song_title}\n"
        f"【谱面作者】{song_mapper or 'Community'}\n"
        "【硬件设备】Meta Quest 3 (Stand-Alone)\n"
        "【难度模式】Expert / Expert+\n"
        f"【累计打卡】Day {day_num}"
    )
    dynamic = f"节奏光剑有氧体能打卡 Day {day_num}: {song_title}{mapper_suffix} #节奏光剑# #BeatSaber# #有氧运动#"

    payload = {
        "copyright": 1,
        "tid": 17,
        "cover": cover_url,
        "title": title,
        "desc_format_id": 0,
        "desc": desc,
        "dynamic": dynamic,
        "interactive": 0,
        "videos": [{"filename": bili_filename, "title": song_title, "desc": ""}],
        "tag": "节奏光剑,VR游戏,BeatSaber,运动打卡,有氧运动,二次元音游",
        "subtitle": {"open": 0, "lan": ""},
        "act_reserve_create": 0,
        "no_reprint": 1,
        "open_elec": 0
    }

    sub_res = requests.post(
        "https://member.bilibili.com/x/vu/web/add/v3",
        params={'csrf': csrf},
        json=payload,
        cookies=cookies,
        headers={'User-Agent': headers['User-Agent'], 'Referer': headers['Referer'], 'Content-Type': 'application/json'}
    ).json()

    if sub_res.get('code') != 0:
        raise RuntimeError(f"Submission failed: {sub_res}")

    bvid = sub_res['data']['bvid']
    aid = sub_res['data']['aid']
    print(f"[Sentinel] Success! BVID: {bvid}, URL: https://www.bilibili.com/video/{bvid}")
    return bvid, aid

def scan_and_process():
    dev = check_adb_device()
    if not dev:
        print("[Sentinel] No Quest 3 device connected via ADB.")
        return

    print(f"[Sentinel] Quest 3 detected: {dev}")
    ledger = get_ledger()
    cleaned_files = cleanup_quest_recordings(dev, ledger, retain_days=3)
    processed_files = {r.get('device_filename') for r in ledger.get('records', [])} | {s.get('device_filename') for s in ledger.get('scraps', [])}

    # Search for Beat Saber recordings on Quest
    remote_paths = [
        "/sdcard/Oculus/VideoShots",
        "/sdcard/DCIM",
        "/sdcard/Movies"
    ]
    candidate_files = []
    for rpath in remote_paths:
        try:
            out = run_cmd(f"adb -s {dev} shell ls {rpath}", check=False)
            for line in out.splitlines():
                line = line.strip()
                if "com.beatgames.beatsaber" in line and line.endswith(".mp4"):
                    candidate_files.append((rpath, line))
        except Exception:
            pass

    if not candidate_files:
        print("[Sentinel] No Beat Saber video recordings found on Quest 3.")
        return

    # Group candidates by recording date (YYYY-MM-DD)
    import re
    by_date = {}
    for rpath, fname in candidate_files:
        if fname in processed_files:
            continue
        m = re.search(r'(\d{4})(\d{2})(\d{2})', fname)
        rec_date = f"{m.group(1)}-{m.group(2)}-{m.group(3)}" if m else datetime.now().strftime('%Y-%m-%d')
        by_date.setdefault(rec_date, []).append((rpath, fname))

    if not by_date:
        print("[Sentinel] All Quest 3 Beat Saber recordings are already processed.")
        return

    published_dates = {r.get('date') for r in ledger.get('records', []) if r.get('date')}
    os.makedirs(LOCAL_VIDEO_DIR, exist_ok=True)

    for rec_date in sorted(by_date.keys()):
        files_for_date = by_date[rec_date]
        if rec_date in published_dates:
            print(f"[Sentinel] Date {rec_date} already has a published video. Archiving {len(files_for_date)} extra clip(s) without uploading.")
            for _, fname in files_for_date:
                ledger.setdefault('scraps', []).append({
                    'device_filename': fname,
                    'date': rec_date,
                    'reason': 'daily_quota_already_published',
                    'skipped_at': datetime.now().isoformat()
                })
                processed_files.add(fname)
            save_ledger(ledger)
            continue

        # Pull and probe durations for this date to pick the single best workout video
        valid_candidates = []
        for rpath, fname in files_for_date:
            remote_full = f"{rpath}/{fname}"
            local_full = os.path.join(LOCAL_VIDEO_DIR, fname)
            print(f"[Sentinel] Pulling candidate {fname} for {rec_date}...")
            run_cmd(f'adb -s {dev} pull "{remote_full}" "{local_full}"', check=True)
            dur = get_video_duration(local_full)
            if dur < MIN_DURATION_SECONDS:
                print(f"[Sentinel] {fname} duration {dur:.1f}s < {MIN_DURATION_SECONDS}s. Marked as scrap.")
                ledger.setdefault('scraps', []).append({
                    'device_filename': fname,
                    'date': rec_date,
                    'duration': dur,
                    'reason': 'duration_too_short',
                    'skipped_at': datetime.now().isoformat()
                })
                processed_files.add(fname)
            else:
                valid_candidates.append({
                    'fname': fname,
                    'local_full': local_full,
                    'duration': dur
                })

        if not valid_candidates:
            save_ledger(ledger)
            print(f"[Sentinel] No suitable (>= {MIN_DURATION_SECONDS}s) video found for {rec_date}.")
            continue

        # Pick the single longest/most complete workout video for this day
        valid_candidates.sort(key=lambda x: x['duration'], reverse=True)
        best = valid_candidates[0]
        extras = valid_candidates[1:]

        for ex in extras:
            print(f"[Sentinel] Archiving shorter same-day clip {ex['fname']} ({ex['duration']:.1f}s) without uploading.")
            ledger.setdefault('scraps', []).append({
                'device_filename': ex['fname'],
                'date': rec_date,
                'duration': ex['duration'],
                'reason': 'daily_best_already_selected',
                'skipped_at': datetime.now().isoformat()
            })
            processed_files.add(ex['fname'])

        fname = best['fname']
        local_full = best['local_full']
        dur = best['duration']
        cover_path = os.path.join(LOCAL_VIDEO_DIR, f"{fname}.jpg")

        print(f"[Sentinel] Selected best video for {rec_date}: {fname} ({dur:.1f}s)")
        print("[Sentinel] Extracting cover frame at 00:00:25...")
        run_cmd(f'ffmpeg -y -ss 00:00:25 -i "{local_full}" -vframes 1 -q:v 2 "{cover_path}"', check=False)

        existing_dates = sorted(list({r.get('date') for r in ledger.get('records', []) if r.get('date')}))
        day_num = (len(existing_dates) + 1) if rec_date not in existing_dates else (existing_dates.index(rec_date) + 1)

        song_title, song_mapper = resolve_song_metadata(dev, dur)
        print(f"[Sentinel] Matched song: {song_title} ({song_mapper})")

        try:
            bvid, aid = upload_to_bilibili(local_full, cover_path, day_num, song_title, song_mapper)
            ledger['total_days'] = max(ledger.get('total_days', 0), day_num)
            ledger['records'].append({
                'day': day_num,
                'date': rec_date,
                'duration_seconds': dur,
                'device_filename': fname,
                'song_title': song_title,
                'song_mapper': song_mapper,
                'bvid': bvid,
                'aid': aid,
                'url': f"https://www.bilibili.com/video/{bvid}",
                'uploaded_at': datetime.now().isoformat()
            })
            save_ledger(ledger)
            processed_files.add(fname)
            published_dates.add(rec_date)
            print(f"[Sentinel] Published Day {day_num} ({rec_date}): {bvid}")
        except Exception as e:
            print(f"[Sentinel] Upload error for {fname}: {e}")

def get_chromaprint_raw(media_path, limit_sec=None):
    cmd = ['ffmpeg', '-v', 'error', '-i', media_path]
    if limit_sec:
        cmd += ['-t', str(limit_sec)]
    cmd += ['-f', 'chromaprint', '-fp_format', 'raw', '-']
    raw = subprocess.run(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE).stdout
    n = len(raw) // 4
    return list(struct.unpack(f'<{n}I', raw[:n * 4])) if n > 0 else []

def chromaprint_similarity(fp_clip, fp_song):
    if len(fp_clip) < 30 or len(fp_song) < 30:
        return 0.0
    sub = fp_clip[min(20, len(fp_clip) // 4):min(len(fp_clip), 140)]
    if len(sub) > len(fp_song):
        sub = sub[:len(fp_song)]
    best = 0.0
    for offset in range(0, len(fp_song) - len(sub) + 1, 2):
        diff_bits = sum((a ^ b).bit_count() for a, b in zip(sub, fp_song[offset:offset + len(sub)]))
        sim = 1.0 - diff_bits / (len(sub) * 32.0)
        if sim > best:
            best = sim
    return best

def extract_keyframes(video_path, duration):
    """Extract start/mid/end keyframes for multimodal LLM visual inspection."""
    frames_dir = os.path.join(LOCAL_VIDEO_DIR, 'frames')
    os.makedirs(frames_dir, exist_ok=True)
    base = os.path.basename(video_path)
    t_start = min(2.0, max(0.5, duration * 0.02))
    t_mid = duration * 0.5
    t_end = max(0.5, duration - 6.0)
    out_paths = {}
    for tag, ts in [('start', t_start), ('mid', t_mid), ('end', t_end)]:
        p = os.path.join(frames_dir, f"{base}_{tag}.jpg")
        run_cmd(f'ffmpeg -y -ss {ts:.2f} -i "{video_path}" -vframes 1 -q:v 3 "{p}"', check=False)
        if os.path.exists(p):
            out_paths[tag] = p
    return out_paths

def get_recent_songs_with_fp(dev):
    """Return top 15 recently played songs with cached chromaprint fingerprints."""
    import tempfile
    os.makedirs(LOCAL_VIDEO_DIR, exist_ok=True)
    rp_local = os.path.join(LOCAL_VIDEO_DIR, 'RecentlyPlayed.json')
    cs_local = os.path.join(LOCAL_VIDEO_DIR, 'CachedSongData.json')
    fp_cache_path = os.path.join(LOCAL_VIDEO_DIR, 'fp_cache.json')
    subprocess.run(['adb', '-s', dev, 'pull', '/sdcard/ModData/com.beatgames.beatsaber/Configs/RecentlyPlayed.json', rp_local], stdout=subprocess.PIPE, stderr=subprocess.PIPE)
    subprocess.run(['adb', '-s', dev, 'pull', '/sdcard/ModData/com.beatgames.beatsaber/Mods/SongCore/CachedSongData.json', cs_local], stdout=subprocess.PIPE, stderr=subprocess.PIPE)
    if not os.path.exists(rp_local) or not os.path.exists(cs_local):
        return []
    with open(rp_local, 'r', encoding='utf-8', errors='ignore') as f:
        rp = json.load(f)
    with open(cs_local, 'r', encoding='utf-8', errors='ignore') as f:
        cached = json.load(f)
    fp_cache = {}
    if os.path.exists(fp_cache_path):
        try:
            with open(fp_cache_path, 'r', encoding='utf-8') as f:
                fp_cache = json.load(f)
        except Exception:
            fp_cache = {}

    sha_map = {info.get('sha1', '').upper(): (path, float(info.get('songDuration', 0) or 0))
               for path, info in cached.items() if info.get('sha1')}
    results = []
    seen = set()
    with tempfile.TemporaryDirectory() as tmp:
        for item in rp.get('History of played hashes', [])[:15]:
            h = item.replace('custom_level_', '').upper()
            if h in sha_map and h not in seen:
                seen.add(h)
                path, sdur = sha_map[h]
                if h in fp_cache:
                    results.append(fp_cache[h])
                    continue
                title, mapper, song_file = path.split('/')[-1], "", "song.egg"
                for infoname in ('Info.dat', 'info.dat'):
                    res = subprocess.run(['adb', '-s', dev, 'shell', 'cat', f'"{path}/{infoname}"'], stdout=subprocess.PIPE, stderr=subprocess.PIPE)
                    if res.returncode == 0 and res.stdout.strip().startswith(b'{'):
                        ij = json.loads(res.stdout.decode('utf-8', errors='ignore'))
                        title = (ij.get('_songName') or title).strip()
                        mapper = (ij.get('_levelAuthorName') or '').strip()
                        song_file = ij.get('_songFilename') or 'song.egg'
                        break
                local_audio = os.path.join(tmp, h + '.ogg')
                subprocess.run(['adb', '-s', dev, 'pull', f'{path}/{song_file}', local_audio], stdout=subprocess.PIPE, stderr=subprocess.PIPE)
                fp = get_chromaprint_raw(local_audio) if os.path.exists(local_audio) else []
                entry = {'hash': h, 'title': title, 'mapper': mapper, 'duration_seconds': round(sdur, 1), 'fp': fp}
                fp_cache[h] = entry
                results.append(entry)
    with open(fp_cache_path, 'w', encoding='utf-8') as f:
        json.dump(fp_cache, f, ensure_ascii=False)
    return results

def match_song_by_fingerprint(video_path, recent_songs):
    fp_vid = get_chromaprint_raw(video_path, limit_sec=45)
    best_entry, best_sim = None, 0.0
    for s in recent_songs:
        sim = chromaprint_similarity(fp_vid, s.get('fp', []))
        if sim > best_sim:
            best_sim = sim
            best_entry = s
    if best_entry and best_sim >= 0.72:
        return {'title': best_entry['title'], 'mapper': best_entry['mapper'], 'similarity': round(best_sim, 4), 'confident': True}
    return {'title': 'Beat Saber Cardio', 'mapper': 'Community', 'similarity': round(best_sim, 4), 'confident': False}

def cleanup_quest_recordings(dev, ledger, retain_days=3):
    """Safely remove Quest 3 recordings older than retain_days ONLY if already archived in ledger and backed up locally."""
    import re
    from datetime import timedelta
    cutoff_date = (datetime.now() - timedelta(days=retain_days)).strftime('%Y-%m-%d')
    processed = {r.get('device_filename') for r in ledger.get('records', [])} | {s.get('device_filename') for s in ledger.get('scraps', [])}
    cleaned = []
    for rpath in ["/sdcard/Oculus/VideoShots", "/sdcard/DCIM", "/sdcard/Movies"]:
        try:
            out = run_cmd(f"adb -s {dev} shell ls {rpath}", check=False)
            for line in out.splitlines():
                fname = line.strip()
                if "com.beatgames.beatsaber" not in fname or not fname.endswith(".mp4"):
                    continue
                if fname not in processed:
                    continue
                m = re.search(r'(\d{4})(\d{2})(\d{2})', fname)
                if not m:
                    continue
                rec_date = f"{m.group(1)}-{m.group(2)}-{m.group(3)}"
                if rec_date >= cutoff_date:
                    continue
                local_full = os.path.join(LOCAL_VIDEO_DIR, fname)
                if not os.path.exists(local_full) or os.path.getsize(local_full) == 0:
                    continue
                size_mb = round(os.path.getsize(local_full) / (1024 * 1024), 2)
                run_cmd(f'adb -s {dev} shell rm "{rpath}/{fname}"', check=True)
                cleaned.append({'filename': fname, 'date': rec_date, 'freed_mb': size_mb})
        except Exception:
            pass
    return cleaned

def scan_for_llm():
    """Pull new recordings, extract start/mid/end keyframes, and output JSON for LLM decision."""
    dev = check_adb_device()
    if not dev:
        print(json.dumps({"status": "disconnected", "message": "No Quest 3 connected via ADB."}, ensure_ascii=False))
        return

    ledger = get_ledger()
    cleaned_files = cleanup_quest_recordings(dev, ledger, retain_days=3)
    processed_files = {r.get('device_filename') for r in ledger.get('records', [])} | {s.get('device_filename') for s in ledger.get('scraps', [])}
    published_dates = {r.get('date') for r in ledger.get('records', []) if r.get('date')}

    import re
    by_date = {}
    for rpath in ["/sdcard/Oculus/VideoShots", "/sdcard/DCIM", "/sdcard/Movies"]:
        try:
            out = run_cmd(f"adb -s {dev} shell ls {rpath}", check=False)
            for line in out.splitlines():
                fname = line.strip()
                if "com.beatgames.beatsaber" in fname and fname.endswith(".mp4") and fname not in processed_files:
                    m = re.search(r'(\d{4})(\d{2})(\d{2})', fname)
                    rec_date = f"{m.group(1)}-{m.group(2)}-{m.group(3)}" if m else datetime.now().strftime('%Y-%m-%d')
                    by_date.setdefault(rec_date, []).append((rpath, fname))
        except Exception:
            pass

    if not by_date:
        print(json.dumps({"status": "idle", "message": "No new Beat Saber recordings found.", "cleaned_on_quest": cleaned_files}, ensure_ascii=False))
        return

    os.makedirs(LOCAL_VIDEO_DIR, exist_ok=True)
    recent_songs = get_recent_songs_with_fp(dev)
    candidates_by_date = {}
    for rec_date in sorted(by_date.keys()):
        if rec_date in published_dates:
            for _, fname in by_date[rec_date]:
                ledger.setdefault('scraps', []).append({
                    'device_filename': fname, 'date': rec_date,
                    'reason': 'daily_quota_already_published', 'skipped_at': datetime.now().isoformat()
                })
            save_ledger(ledger)
            continue

        day_list = []
        for rpath, fname in by_date[rec_date]:
            local_full = os.path.join(LOCAL_VIDEO_DIR, fname)
            if not os.path.exists(local_full):
                run_cmd(f'adb -s {dev} pull "{rpath}/{fname}" "{local_full}"', check=True)
            dur = get_video_duration(local_full)
            if dur < MIN_DURATION_SECONDS:
                ledger.setdefault('scraps', []).append({
                    'device_filename': fname, 'date': rec_date, 'duration': dur,
                    'reason': 'duration_too_short', 'skipped_at': datetime.now().isoformat()
                })
                continue
            frames = extract_keyframes(local_full, dur)
            matched = match_song_by_fingerprint(local_full, recent_songs)
            day_list.append({
                'filename': fname,
                'local_path': local_full,
                'duration_seconds': round(dur, 1),
                'matched_song': matched,
                'keyframes': frames
            })
        save_ledger(ledger)
        if day_list:
            candidates_by_date[rec_date] = day_list

    if not candidates_by_date:
        print(json.dumps({"status": "idle", "message": "No suitable (>=60s) recordings for unpublished dates.", "cleaned_on_quest": cleaned_files}, ensure_ascii=False))
        return

    print(json.dumps({
        "status": "candidates_ready",
        "cleaned_on_quest": cleaned_files,
        "candidates_by_date": candidates_by_date
    }, ensure_ascii=False, indent=2))

def publish_selected(filename, song_title, song_mapper=""):
    """Publish the LLM-selected video for its recording date and archive same-day extras."""
    import re
    local_full = filename if os.path.isabs(filename) else os.path.join(LOCAL_VIDEO_DIR, filename)
    fname = os.path.basename(local_full)
    if not os.path.exists(local_full):
        raise FileNotFoundError(f"Video file not found: {local_full}")

    m = re.search(r'(\d{4})(\d{2})(\d{2})', fname)
    rec_date = f"{m.group(1)}-{m.group(2)}-{m.group(3)}" if m else datetime.now().strftime('%Y-%m-%d')
    dur = get_video_duration(local_full)
    cover_path = os.path.join(LOCAL_VIDEO_DIR, f"{fname}.jpg")
    run_cmd(f'ffmpeg -y -ss 00:00:25 -i "{local_full}" -vframes 1 -q:v 2 "{cover_path}"', check=False)

    ledger = get_ledger()
    existing_dates = sorted(list({r.get('date') for r in ledger.get('records', []) if r.get('date')}))
    day_num = (len(existing_dates) + 1) if rec_date not in existing_dates else (existing_dates.index(rec_date) + 1)

    bvid, aid = upload_to_bilibili(local_full, cover_path, day_num, song_title, song_mapper)
    ledger['total_days'] = max(ledger.get('total_days', 0), day_num)
    ledger['records'].append({
        'day': day_num, 'date': rec_date, 'duration_seconds': round(dur, 1),
        'device_filename': fname, 'song_title': song_title, 'song_mapper': song_mapper,
        'bvid': bvid, 'aid': aid, 'url': f"https://www.bilibili.com/video/{bvid}",
        'uploaded_at': datetime.now().isoformat()
    })
    # Mark other local files from same date as archived
    recorded_names = {r.get('device_filename') for r in ledger['records']} | {s.get('device_filename') for s in ledger.get('scraps', [])}
    date_compact = rec_date.replace('-', '')
    for f in os.listdir(LOCAL_VIDEO_DIR):
        if f.endswith('.mp4') and date_compact in f and f not in recorded_names:
            ledger.setdefault('scraps', []).append({
                'device_filename': f, 'date': rec_date,
                'reason': 'daily_best_already_selected', 'skipped_at': datetime.now().isoformat()
            })
    save_ledger(ledger)
    print(f"[Sentinel] Published Day {day_num} ({rec_date}): {bvid} | {song_title} ({song_mapper})")

if __name__ == '__main__':
    parser = argparse.ArgumentParser(description="Beat Saber Bilibili Auto Upload Sentinel")
    parser.add_argument('--scan', action='store_true', help="Scan Quest 3 and extract keyframes for LLM visual review")
    parser.add_argument('--publish', action='store_true', help="Publish the LLM-selected video to Bilibili")
    parser.add_argument('--file', type=str, help="Selected video filename or path for --publish")
    parser.add_argument('--title', type=str, default="Beat Saber Cardio", help="Verified song title for --publish")
    parser.add_argument('--mapper', type=str, default="", help="Verified song mapper for --publish")
    parser.add_argument('--once', action='store_true', help="Legacy unattended mode")
    parser.add_argument('--refresh-cookie', action='store_true', help="Check and auto-refresh Bilibili cookies if needed")
    args = parser.parse_args()
    if args.refresh_cookie:
        ensure_fresh_bilibili_cookies()
        print("[Sentinel] Bilibili cookies verified/fresh.")
    elif args.scan:
        try:
            ensure_fresh_bilibili_cookies()
        except Exception as e:
            print(f"[Sentinel] Cookie pre-check warning: {e}")
        scan_for_llm()
    elif args.publish:
        if not args.file:
            raise ValueError("--file is required with --publish")
        publish_selected(args.file, args.title, args.mapper)
    else:
        scan_and_process()
