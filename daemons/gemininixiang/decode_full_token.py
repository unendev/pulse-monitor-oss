import json
import base64

# Load first token
path1 = r"C:\Users\a1634\.gemini\antigravity\brain\c0a9934d-67d2-4e8d-97dc-18d43fcf708d\.system_generated\steps\89\output.txt"
with open(path1, "r", encoding="utf-8") as f:
    text1 = f.read()

json_start1 = text1.find("[")
json_end1 = text1.rfind("]") + 1
json_str1 = text1[json_start1:json_end1]
data1 = json.loads(json_str1)
from urllib.parse import parse_qs
form_data1 = parse_qs(data1[0]["fullBody"])
f_req1 = form_data1["f.req"][0]
inner_json_str1 = json.loads(f_req1)[1]
token1 = json.loads(inner_json_str1)[3]

# Load second token
path2 = r"C:\Users\a1634\.gemini\antigravity\brain\c0a9934d-67d2-4e8d-97dc-18d43fcf708d\.system_generated\steps\125\output.txt"
with open(path2, "r", encoding="utf-8") as f:
    text2 = f.read()

json_start2 = text2.find("[")
json_end2 = text2.rfind("]") + 1
json_str2 = text2[json_start2:json_end2]
data2 = json.loads(json_str2)
form_data2 = parse_qs(data2[0]["fullBody"])
f_req2 = form_data2["f.req"][0]
inner_json_str2 = json.loads(f_req2)[1]
token2 = json.loads(inner_json_str2)[3]

def decode_token(t):
    # Strip leading '!'
    s = t[1:]
    rem = len(s) % 4
    if rem > 0:
        s += "=" * (4 - rem)
    return base64.urlsafe_b64decode(s)

d1 = decode_token(token1)
d2 = decode_token(token2)

print("token1 length:", len(token1))
print("token2 length:", len(token2))
print("decoded1 length:", len(d1))
print("decoded2 length:", len(d2))

# Find common prefix length in decoded bytes
common_len = 0
for i in range(min(len(d1), len(d2))):
    if d1[i] == d2[i]:
        common_len += 1
    else:
        break
print("Common decoded prefix length:", common_len)

# Let's inspect the decoded content structure.
# Many Google tokens are serialized protocol buffers.
# We can print readable strings or try to parse
print("d1 readable snippets:")
for i in range(0, len(d1), 100):
    chunk = d1[i:i+100]
    chars = "".join(chr(b) if 32 <= b < 127 else "." for b in chunk)
    print(f"{i:04d}: {chars}")

print("\n--- DIFFERENCE IN D2 AFTER COMMON PREFIX ---")
diff_start = common_len
print(f"Diff start index: {diff_start}")
print("d1 bytes around diff:", d1[diff_start:diff_start+50].hex())
print("d2 bytes around diff:", d2[diff_start:diff_start+50].hex())
print("d1 readable around diff:", "".join(chr(b) if 32 <= b < 127 else "." for b in d1[diff_start:diff_start+50]))
print("d2 readable around diff:", "".join(chr(b) if 32 <= b < 127 else "." for b in d2[diff_start:diff_start+50]))
