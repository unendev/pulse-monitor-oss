import json
import base64
import re

# Load tokens
path1 = r"C:\Users\a1634\.gemini\antigravity\brain\c0a9934d-67d2-4e8d-97dc-18d43fcf708d\.system_generated\steps\89\output.txt"
with open(path1, "r", encoding="utf-8") as f:
    text1 = f.read()

json_start1 = text1.find("[")
json_end1 = text1.rfind("]") + 1
data1 = json.loads(text1[json_start1:json_end1])
from urllib.parse import parse_qs
form_data1 = parse_qs(data1[0]["fullBody"])
f_req1 = form_data1["f.req"][0]
token1 = json.loads(json.loads(f_req1)[1])[3]

path2 = r"C:\Users\a1634\.gemini\antigravity\brain\c0a9934d-67d2-4e8d-97dc-18d43fcf708d\.system_generated\steps\125\output.txt"
with open(path2, "r", encoding="utf-8") as f:
    text2 = f.read()

data2 = json.loads(text2[text2.find("["):text2.rfind("]")+1])
form_data2 = parse_qs(data2[0]["fullBody"])
f_req2 = form_data2["f.req"][0]
token2 = json.loads(json.loads(f_req2)[1])[3]

def decode(t):
    s = t[1:]
    rem = len(s) % 4
    if rem > 0:
        s += "=" * (4 - rem)
    return base64.urlsafe_b64decode(s)

d1 = decode(token1)
d2 = decode(token2)

# Extract printable strings of length >= 4
def get_strings(data):
    res = []
    curr = []
    for b in data:
        if 32 <= b < 127:
            curr.append(chr(b))
        else:
            if len(curr) >= 4:
                res.append("".join(curr))
            curr = []
    if len(curr) >= 4:
        res.append("".join(curr))
    return res

print("--- Strings in Token 1 ---")
for s in get_strings(d1):
    print(repr(s))

print("\n--- Strings in Token 2 ---")
for s in get_strings(d2):
    print(repr(s))

# Check for config values
from server import load_config, _config
load_config()
cfg = _config[0]

print("\n--- Checking for Config matches in Token 1/2 ---")
for key, val in cfg.items():
    if isinstance(val, str) and len(val) > 5:
        # Check first 10 chars
        prefix = val[:10]
        if prefix.encode('utf-8') in d1:
            print(f"Match found for {key} (prefix: {prefix}) in d1")
        if prefix.encode('utf-8') in d2:
            print(f"Match found for {key} (prefix: {prefix}) in d2")
