import re

with open("gemini_home.html", encoding="utf-8") as f:
    html = f.read()

print("HTML length:", len(html))

# Search for any string starting with ! followed by word chars of length > 20
matches = re.findall(r'![a-zA-Z0-9_\-]{20,}', html)
print("Found matches count:", len(matches))
for m in set(matches):
    print("MATCH:", m[:80], "... len:", len(m))
