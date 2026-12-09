import json

for step in [89, 125]:
    path = f"C:\\Users\\a1634\\.gemini\\antigravity\\brain\\c0a9934d-67d2-4e8d-97dc-18d43fcf708d\\.system_generated\\steps\\{step}\\output.txt"
    with open(path, "r", encoding="utf-8") as f:
        text = f.read()
    
    json_start = text.find("[")
    json_end = text.rfind("]") + 1
    if json_start != -1 and json_end != -1:
        data = json.loads(text[json_start:json_end])
        print(f"=== STEP {step} === ({len(data)} requests)")
        for idx, req in enumerate(data):
            print(f"{idx}: {req['type']} -> {req['url'][:120]}")
