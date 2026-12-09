import json
import httpx
import time
import uuid
import hashlib
import random
import os

PROXY = "http://127.0.0.1:7897"
os.chdir("D:/Study/Vue-/gemini引流站/gemininixiang")

with open("config_data.json", "r", encoding="utf-8") as f:
    cfg = json.load(f)[0]

full_cookie = cfg.get("FULL_COOKIE", "")
snlm0e = cfg.get("SNLM0E", "")
bl = "boq_gemini-web-uiserver_20261119.05_p0"

client = httpx.Client(
    proxy=PROXY,
    timeout=60.0,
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

# Test puzzle: Knights and Knaves logic puzzle
prompt = (
    "A very tricky logic puzzle: "
    "You meet three inhabitants of an island: Alice, Bob, and Charlie. "
    "Each is either a Knight (always tells the truth) or a Knave (always lies). "
    "Alice says: 'Bob is a knave.' "
    "Bob says: 'Alice and Charlie are of the same type.' "
    "Charlie says: 'Bob is a knave.' "
    "Determine the exact identities (Knight or Knave) of Alice, Bob, and Charlie. "
    "Provide rigorous step-by-step deductive proof, analyzing every possible case."
)

configs_to_test = [
    ("Flash-General (56fdd199312815e2, cat=6, think=1)", "56fdd199312815e2", 6, 1, [[1]]),
    ("Pro-Advanced (e6fa609c3fa255c0, cat=3, think=1)", "e6fa609c3fa255c0", 3, 1, [[1]]),
    ("Pro-Thinking (e6fa609c3fa255c0, cat=3, think=2)", "e6fa609c3fa255c0", 3, 2, [[1]]),
    ("Argon-Advanced (95a4c0abcba24364, cat=3, think=1)", "95a4c0abcba24364", 3, 1, [[1]]),
    ("Argon-Ultra (95a4c0abcba24364, cat=8, think=2)", "95a4c0abcba24364", 8, 2, [[1]]),
]

def run_test(label, mode_id, mode_category, thinking_level, model_code):
    prompt_md5 = hashlib.md5(prompt.encode('utf-8')).hexdigest()
    session_id = str(uuid.uuid4()).upper()

    inner_data = [
        [prompt, 0, None, None, None, None, 0],
        ["en"],
        ["", "", "", None, None, None, None, None, None, ""],
        snlm0e,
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
    f_req_value = json.dumps([None, inner_json], ensure_ascii=False, separators=(',', ':'))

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
        "f.sid": "",
        "hl": "en",
        "_reqid": str(random.randint(100000, 999999)),
        "rt": "c",
    }
    data = {
        "f.req": f_req_value,
        "at": snlm0e,
    }

    t0 = time.time()
    t_first_chunk = None
    chunks_count = 0
    raw_texts = []
    inner_json_last = None

    try:
        req = client.build_request("POST", url, params=params, data=data, headers=headers)
        resp = client.send(req, stream=True)
        if resp.status_code != 200:
            return {"label": label, "error": f"HTTP {resp.status_code}"}

        for line in resp.iter_lines():
            line = line.strip()
            if not line or line.startswith(")]}'") or line.isdigit():
                continue
            try:
                parsed = json.loads(line)
                chunks_count += 1
                if t_first_chunk is None:
                    t_first_chunk = time.time() - t0
                if isinstance(parsed, list) and len(parsed) > 0 and isinstance(parsed[0], list):
                    actual = parsed[0]
                    if len(actual) >= 3 and actual[0] == "wrb.fr" and actual[2]:
                        inner = json.loads(actual[2])
                        inner_json_last = inner
                        if len(inner) > 4 and inner[4]:
                            cands = inner[4]
                            if cands and len(cands) > 0 and len(cands[0]) > 1:
                                txt_list = cands[0][1]
                                if txt_list and isinstance(txt_list, list):
                                    raw_texts.append(txt_list[0])
            except Exception:
                pass

        total_time = time.time() - t0
        final_answer = raw_texts[-1] if raw_texts else ""

        # Inspect inner_json_last structure for any model tags or thinking tokens
        metadata_keys = []
        if inner_json_last:
            metadata_keys = [i for i, x in enumerate(inner_json_last) if x is not None]

        return {
            "label": label,
            "status": 200,
            "total_time": round(total_time, 2),
            "t_first_chunk": round(t_first_chunk or 0, 2),
            "chunks_count": chunks_count,
            "answer_len": len(final_answer),
            "answer_words": len(final_answer.split()),
            "answer_snippet": final_answer[:250].replace("\n", " "),
            "metadata_indices": metadata_keys
        }
    except Exception as e:
        return {"label": label, "error": str(e)}

print("Starting deep reasoning comparison across 5 configurations...", flush=True)
results = []
for label, m_id, m_cat, t_lvl, m_code in configs_to_test:
    print(f"\nTesting: {label}...", flush=True)
    res = run_test(label, m_id, m_cat, t_lvl, m_code)
    results.append(res)
    print(f"  Result: status={res.get('status')} | total_time={res.get('total_time')}s | first_chunk={res.get('t_first_chunk')}s | words={res.get('answer_words')}", flush=True)
    time.sleep(3)

print("\n" + "="*80, flush=True)
print("FINAL REASONING BENCHMARK TABLE:", flush=True)
for r in results:
    print(f"- Config: {r.get('label')}")
    if 'error' in r:
        print(f"  ERROR: {r['error']}")
    else:
        print(f"  Latency: Total {r['total_time']}s | First Chunk {r['t_first_chunk']}s | Chunks: {r['chunks_count']}")
        print(f"  Output: {r['answer_words']} words ({r['answer_len']} chars)")
        print(f"  Snippet: {r['answer_snippet']}")
