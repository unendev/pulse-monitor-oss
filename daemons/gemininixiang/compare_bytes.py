import json
import base64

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
    return bytearray(base64.urlsafe_b64decode(s))

d1 = decode(token1)
d2 = decode(token2)

# Compare byte by byte
print(f"d1 len: {len(d1)}, d2 len: {len(d2)}")
diffs = []
for i in range(min(len(d1), len(d2))):
    if d1[i] != d2[i]:
        diffs.append((i, d1[i], d2[i]))

print("Number of differences in the first min(len1, len2) bytes:", len(diffs))
print("First 20 differences:")
for idx, b1, b2 in diffs[:20]:
    print(f"Index {idx:04d}: d1={b1:02x} d2={b2:02x} (diff: {b1-b2})")

# Let's check where the difference stops or starts
print("\nLet's see if there is a long identical block:")
identical_ranges = []
in_identical = False
start_idx = 0
for i in range(min(len(d1), len(d2))):
    is_same = (d1[i] == d2[i])
    if is_same and not in_identical:
        in_identical = True
        start_idx = i
    elif not is_same and in_identical:
        in_identical = False
        identical_ranges.append((start_idx, i - 1, i - start_idx))

if in_identical:
    identical_ranges.append((start_idx, min(len(d1), len(d2)) - 1, min(len(d1), len(d2)) - start_idx))

print("Identical ranges:")
for r in identical_ranges:
    if r[2] > 10:
        print(f"- Range {r[0]} to {r[1]} (length: {r[2]})")
