import json
import base64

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

s = token1[1:]
rem = len(s) % 4
if rem > 0:
    s += "=" * (4 - rem)
d1 = base64.urlsafe_b64decode(s)

# Print first 20 bytes in binary and hex
for i in range(20):
    print(f"Byte {i:02d}: hex={d1[i]:02x} bin={d1[i]:08b} int={d1[i]}")

# Let's see if we interpret the first few bytes as a little-endian uint64 or uint32
import struct
val_64 = struct.unpack("<Q", d1[:8])[0]
print("uint64 little endian:", val_64)

# Let's check what this uint64 represents if it's divided by 1000 or 1000000
print("If microsecond timestamp:", val_64 / 1000000.0)
print("If millisecond timestamp:", val_64 / 1000.0)

# Let's compare with current time or the request time:
# Request 1 was on Sun, 24 May 2026. Unix timestamp around 1779631787.
# Milliseconds: 1779631787000
# Microseconds: 1779631787000000
print("Target Unix timestamp:", 1779631787)
