import os

subagent_dir = r"C:\Users\a1634\.gemini\antigravity\brain\c0a9934d-67d2-4e8d-97dc-18d43fcf708d"
token = "!kpGlkfX"

print("Searching for token in", subagent_dir)
found = []
for root, dirs, files in os.walk(subagent_dir):
    for file in files:
        if file.endswith((".json", ".txt", ".jsonl")):
            path = os.path.join(root, file)
            try:
                with open(path, "r", encoding="utf-8", errors="ignore") as f:
                    content = f.read()
                    if token in content:
                        found.append((path, len(content)))
            except Exception as e:
                pass

print("Found in:")
for p, l in found:
    print(f"- {p} (size: {l})")
