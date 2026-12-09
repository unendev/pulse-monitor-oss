import json

path = r"C:\Users\a1634\.gemini\antigravity\brain\c0a9934d-67d2-4e8d-97dc-18d43fcf708d\.system_generated\steps\125\output.txt"
with open(path, "r", encoding="utf-8") as f:
    text = f.read()

# The file contains: Script ran on page and returned: \n ```json\n [ ... ] \n ```
# Let's parse the JSON
json_start = text.find("[")
json_end = text.rfind("]") + 1
json_str = text[json_start:json_end]

data = json.loads(json_str)
req = data[0]
print("URL:", req["url"])
print("fullBody length:", len(req["fullBody"]))

# Let's parse the fullBody form data
from urllib.parse import parse_qs, unquote
form_data = parse_qs(req["fullBody"])
f_req = form_data["f.req"][0]
print("f.req length:", len(f_req))

# Decode f.req
f_req_decoded = json.loads(f_req)
print("f.req outer list length:", len(f_req_decoded))
inner_json_str = f_req_decoded[1]
print("inner_json_str length:", len(inner_json_str))

inner_data = json.loads(inner_json_str)
print("inner_data length:", len(inner_data))
print("inner_data[3] token length:", len(inner_data[3]))
print("inner_data[3] token:", inner_data[3])
