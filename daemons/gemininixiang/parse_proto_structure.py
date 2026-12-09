import json
import base64

def decode_varint(data, pos):
    val = 0
    shift = 0
    while True:
        b = data[pos]
        val |= (b & 0x7f) << shift
        pos += 1
        if not (b & 0x80):
            break
        shift += 7
    return val, pos

def parse_protobuf(data, depth=0):
    pos = 0
    indent = "  " * depth
    results = []
    
    while pos < len(data):
        try:
            key, next_pos = decode_varint(data, pos)
        except IndexError:
            break
            
        field_num = key >> 3
        wire_type = key & 0x07
        
        if wire_type == 0: # Varint
            try:
                val, next_pos = decode_varint(data, next_pos)
                results.append(f"{indent}Field {field_num}: Varint({val})")
                pos = next_pos
            except IndexError:
                break
        elif wire_type == 1: # 64-bit
            if next_pos + 8 <= len(data):
                val = data[next_pos:next_pos+8]
                results.append(f"{indent}Field {field_num}: Fixed64({val.hex()})")
                pos = next_pos + 8
            else:
                break
        elif wire_type == 2: # Length-delimited
            try:
                length, next_pos = decode_varint(data, next_pos)
            except IndexError:
                break
            if next_pos + length <= len(data):
                subdata = data[next_pos:next_pos+length]
                # Try parsing as sub-message
                is_sub_msg = False
                if length > 2:
                    try:
                        sub_results = parse_protobuf(subdata, depth + 1)
                        if sub_results and len(sub_results) > 0:
                            # Verify if it decoded nicely (e.g. consumed all or most of it)
                            is_sub_msg = True
                            results.append(f"{indent}Field {field_num}: Message (len={length}) {{")
                            results.extend(sub_results)
                            results.append(f"{indent}}}")
                    except Exception:
                        pass
                
                if not is_sub_msg:
                    # Try to decode as string
                    try:
                        s = subdata.decode('utf-8')
                        # Check if printable
                        if all(32 <= ord(c) < 127 for c in s) and len(s) > 0:
                            results.append(f"{indent}Field {field_num}: String({repr(s)})")
                        else:
                            results.append(f"{indent}Field {field_num}: Bytes(len={length}, hex={subdata.hex()[:60]}...)")
                    except UnicodeDecodeError:
                        results.append(f"{indent}Field {field_num}: Bytes(len={length}, hex={subdata.hex()[:60]}...)")
                pos = next_pos + length
            else:
                break
        elif wire_type == 5: # 32-bit
            if next_pos + 4 <= len(data):
                val = data[next_pos:next_pos+4]
                results.append(f"{indent}Field {field_num}: Fixed32({val.hex()})")
                pos = next_pos + 4
            else:
                break
        else:
            # Unknown wire type, cannot parse further reliably
            results.append(f"{indent}Field {field_num}: Unknown wire type {wire_type} at pos {pos}")
            break
            
    return results

# Load token1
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

print("=== PROTOBUF STRUCTURE OF TOKEN 1 ===")
structure = parse_protobuf(d1)
for line in structure[:100]: # Print first 100 lines
    print(line)
if len(structure) > 100:
    print(f"... and {len(structure) - 100} more lines")
