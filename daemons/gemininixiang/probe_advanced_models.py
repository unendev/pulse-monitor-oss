import json
import httpx
import re
import time
import uuid
import hashlib
import random
import sys

# Configure proxy
PROXY = "http://127.0.0.1:7897"

with open("config_data.json", "r", encoding="utf-8") as f:
    configs = json.load(f)

print(f"Loaded {len(configs)} accounts from config_data.json", flush=True)

# Select account 0 as primary test subject
account_idx = 0
cfg = configs[account_idx]
print(f"Testing with Account {account_idx}:", flush=True)

full_cookie = cfg.get("FULL_COOKIE", "")
snlm0e = cfg.get("SNLM0E", "")
push_id = cfg.get("PUSH_ID", "")
bl = "boq_assistant-bard-web-server_20260521.02_p1"

# Create HTTP client
client = httpx.Client(
    proxy=PROXY,
    timeout=30.0,
    headers={
        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
        "Referer": "https://gemini.google.com/",
        "Origin": "https://gemini.google.com",
    }
)
for item in full_cookie.split(";"):
    if "=" in item:
        k, v = item.strip().split("=", 1)
        client.cookies.set(k.strip(), v.strip(), domain=".google.com")

# 1. Physical verification of Account Status & HTML
print("\n=== STEP 1: Account Status & Subscription Verification ===", flush=True)
try:
    resp = client.get("https://gemini.google.com/app")
    print(f"GET https://gemini.google.com/app -> Status: {resp.status_code}, Final URL: {resp.url}", flush=True)
    html = resp.text
    print(f"HTML Page size: {len(html)} bytes", flush=True)

    # Search SNlM0e
    m_snlm = re.search(r'"SNlM0e":"([^"]+)"', html)
    current_snlm = m_snlm.group(1) if m_snlm else snlm0e
    print(f"Extracted SNlM0e from page: {current_snlm[:20]}... (matches config: {current_snlm == snlm0e})", flush=True)

    # Search bl (backend build label)
    m_bl = re.search(r'"cfb2h":"([^"]+)"', html)
    if m_bl:
        bl = m_bl.group(1)
        print(f"Extracted bl from page: {bl}", flush=True)

    # Search f.sid
    m_fsid = re.search(r'"FdrFJe":"([^"]+)"', html)
    f_sid = m_fsid.group(1) if m_fsid else ""
    print(f"Extracted f.sid from page: {f_sid}", flush=True)

    # Search for subscription / tier indicators
    print("\n--- Subscription / Tier Signals in Page ---", flush=True)
    for sig in ["is_advanced", "is_pro", "is_paid", "advanced", "bard-color-bard-avatar-v2-advanced", "gemini-advanced", "explore-plan"]:
        matches = [m.start() for m in re.finditer(re.escape(sig), html, re.IGNORECASE)]
        print(f"Signal '{sig}': {len(matches)} occurrences")

    # Check if page has Advanced header or toggle
    if "gemini-advanced" in html.lower() or "explore-plan/gemini-advanced" in html:
        print("Page contains gemini-advanced references.")

except Exception as e:
    print(f"Error checking gemini home: {e}", flush=True)
    current_snlm = snlm0e
    f_sid = ""

# 2. Build test runner for StreamGenerate
def test_stream_generate(test_name, mode_id, mode_category, thinking_level, model_code):
    print(f"\n" + "="*70, flush=True)
    print(f"TEST: {test_name}", flush=True)
    print(f"  Parameters: mode_id={mode_id}, mode_category={mode_category}, thinking_level={thinking_level}, model_code={model_code}", flush=True)

    prompt_text = "What is your exact model version, foundation architecture, and internal name? Answer concisely in 2 sentences."
    prompt_md5 = hashlib.md5(prompt_text.encode('utf-8')).hexdigest()
    session_id = str(uuid.uuid4()).upper()

    inner_data = [
        [prompt_text, 0, None, None, None, None, 0],
        ["zh-CN"],
        ["", "", "", None, None, None, None, None, None, ""],
        current_snlm,
        prompt_md5,
        None,
        [1],
        1,
        None,
        None,
        1,
        0,
        None,
        None,
        None,
        None,
        None,
        model_code,
        0,
        None,
        None,
        None,
        None,
        None,
        None,
        None,
        None,
        1,
        None,
        None,
        [4],
        None,
        None,
        None,
        None,
        None,
        None,
        None,
        None,
        None,
        None,
        [1],
        None,
        None,
        None,
        None,
        None,
        None,
        None,
        None,
        None,
        None,
        None,
        0,
        None,
        None,
        None,
        None,
        None,
        session_id,
        None,
        [],
        None,
        None,
        None,
        None,
        None,
        None,
        2,
        None,
        None,
        None,
        None,
        None,
        None,
        None,
        None,
        None,
        None,
        1,
        1
    ]

    inner_json = json.dumps(inner_data, ensure_ascii=False, separators=(',', ':'))
    outer_data = [None, inner_json]
    f_req_value = json.dumps(outer_data, ensure_ascii=False, separators=(',', ':'))

    jspb_array = [
        1,
        None,
        None,
        None,
        mode_id,
        None,
        None,
        0,
        [4, 5, 6, 8, 16, 19, 20],
        None,
        None,
        2,
        None,
        None,
        mode_category,
        thinking_level,
        str(uuid.uuid4()).upper(),
        [bl]
    ]

    headers = {
        "Content-Type": "application/x-www-form-urlencoded;charset=utf-8",
        "X-Same-Domain": "1",
        "x-goog-ext-73010989-jspb": "[0]",
        "x-goog-ext-73010990-jspb": "[0,0,0]",
        "x-goog-ext-525001261-jspb": json.dumps(jspb_array, separators=(',', ':')),
    }

    url = "https://gemini.google.com/_/BardChatUi/data/assistant.lamda.BardFrontendService/StreamGenerate"
    params = {
        "bl": bl,
        "f.sid": f_sid,
        "hl": "zh-CN",
        "_reqid": str(random.randint(100000, 999999)),
        "rt": "c",
    }
    data = {
        "f.req": f_req_value,
        "at": current_snlm,
    }

    t0 = time.time()
    try:
        req = client.build_request("POST", url, params=params, data=data, headers=headers)
        resp = client.send(req, stream=True)
        dt = time.time() - t0
        print(f"  HTTP Response: {resp.status_code} (took {dt:.2f}s)", flush=True)

        if resp.status_code != 200:
            content = resp.read().decode('utf-8', errors='ignore')
            print(f"  HTTP Error body: {content[:300]}", flush=True)
            return {"status": resp.status_code, "error": content[:200]}

        # Read streaming lines
        lines = []
        raw_text_chunks = []
        full_chunks = []
        for line in resp.iter_lines():
            line = line.strip()
            if not line:
                continue
            lines.append(line)
            # Try to parse line
            if line.startswith(")]}'"):
                continue
            if line.isdigit():
                continue
            try:
                chunk_data = json.loads(line)
                full_chunks.append(chunk_data)
                # extract candidate text
                # Typical format: [["wrb.fr", null, "inner_json_string", ...]]
                for item in chunk_data:
                    if isinstance(item, list) and len(item) > 2 and item[0] == "wrb.fr":
                        payload_str = item[2]
                        if payload_str:
                            payload = json.loads(payload_str)
                            # inspect payload structure for model answer
                            # payload[4] -> candidates
                            if len(payload) > 4 and payload[4]:
                                for cand in payload[4]:
                                    if len(cand) > 1 and cand[1]:
                                        for part in cand[1]:
                                            if isinstance(part, str):
                                                raw_text_chunks.append(part)
            except Exception:
                pass

        full_reply = "".join(raw_text_chunks)
        print(f"  Parsed chunks count: {len(full_chunks)}, text chunks count: {len(raw_text_chunks)}", flush=True)
        print(f"  Full reply ({len(full_reply)} chars):", flush=True)
        print(f"  >>> {full_reply.strip()[:300]}", flush=True)

        # Look for model indicators in payload
        payload_dump = json.dumps(full_chunks, ensure_ascii=False)
        print(f"  Total stream payload size: {len(payload_dump)} chars", flush=True)
        
        # Check for refusal / stub keywords
        refusal_found = False
        for refusal_kw in ["作为一个语言模型", "身为一个语言模型", "我没办法提供这方面的帮助", "超出我的程序逻辑范畴"]:
            if refusal_kw in full_reply:
                print(f"  [REFUSAL DETECTED]: Found stub '{refusal_kw}'", flush=True)
                refusal_found = True

        return {
            "status": resp.status_code,
            "reply": full_reply.strip(),
            "refusal": refusal_found,
            "raw_len": len(payload_dump)
        }

    except Exception as e:
        print(f"  Exception during request: {e}", flush=True)
        return {"status": -1, "error": str(e)}

# Execute matrix of tests
tests = [
    # Baseline: Current production setting (Flash + mode_category=6)
    ("Baseline: Flash (56fdd199312815e2) + mode_category=6 + model_code=[[1]]",
     "56fdd199312815e2", 6, 1, [[1]]),

    # Test A1: Pro (e6fa609c3fa255c0) + mode_category=3 (Advanced Pro Container) + model_code=[[1]]
    ("Test A1: Pro (e6fa609c3fa255c0) + mode_category=3 + model_code=[[1]]",
     "e6fa609c3fa255c0", 3, 1, [[1]]),

    # Test A2: Pro (e6fa609c3fa255c0) + mode_category=6 (Standard Container) + model_code=[[1]]
    ("Test A2: Pro (e6fa609c3fa255c0) + mode_category=6 + model_code=[[1]]",
     "e6fa609c3fa255c0", 6, 1, [[1]]),

    # Test A3: Pro (e6fa609c3fa255c0) + mode_category=3 + thinking_level=2 (Extended Thinking)
    ("Test A3: Pro (e6fa609c3fa255c0) + mode_category=3 + thinking_level=2",
     "e6fa609c3fa255c0", 3, 2, [[1]]),

    # Test B1: Argon (95a4c0abcba24364) + mode_category=3 + model_code=[[1]]
    ("Test B1: Argon (95a4c0abcba24364) + mode_category=3 + model_code=[[1]]",
     "95a4c0abcba24364", 3, 1, [[1]]),

    # Test B2: Argon (95a4c0abcba24364) + mode_category=6 + model_code=[[1]]
    ("Test B2: Argon (95a4c0abcba24364) + mode_category=6 + model_code=[[1]]",
     "95a4c0abcba24364", 6, 1, [[1]]),

    # Test B3: Argon (95a4c0abcba24364) + mode_category=8 (Ultra Container) + model_code=[[1]]
    ("Test B3: Argon (95a4c0abcba24364) + mode_category=8 + model_code=[[1]]",
     "95a4c0abcba24364", 8, 1, [[1]]),

    # Test C1: Flash-Lite (8c46e95b1a07cecc) + mode_category=6 + model_code=[[1]]
    ("Test C1: Flash-Lite (8c46e95b1a07cecc) + mode_category=6 + model_code=[[1]]",
     "8c46e95b1a07cecc", 6, 1, [[1]]),

    # Test D1: Pro with model_code=[[0]]
    ("Test D1: Pro (e6fa609c3fa255c0) + mode_category=3 + model_code=[[0]]",
     "e6fa609c3fa255c0", 3, 1, [[0]]),
]

results = []
for name, m_id, m_cat, t_lvl, m_code in tests:
    res = test_stream_generate(name, m_id, m_cat, t_lvl, m_code)
    results.append((name, res))
    time.sleep(2)  # avoid rapid bursts

print("\n" + "="*70, flush=True)
print("SUMMARY TABLE OF TEST RESULTS:", flush=True)
for name, r in results:
    status = r.get("status")
    reply_len = len(r.get("reply", ""))
    is_refusal = r.get("refusal", False)
    err = r.get("error", "")
    print(f"- {name}")
    print(f"  Status: {status} | ReplyLen: {reply_len} | Refusal: {is_refusal} | Error: {err[:50]}")
    if reply_len > 0:
        print(f"  Sample: {r.get('reply')[:120]}...")
