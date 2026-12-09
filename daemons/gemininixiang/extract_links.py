import re

content_path = r"C:\Users\a1634\.gemini\antigravity\brain\c0a71171-a43f-4fac-834f-a72c2424f934\.system_generated\steps\994\content.md"
with open(content_path, "r", encoding="utf-8") as f:
    html = f.read()

# find all links in the html
links = re.findall(r'href=["\']([^"\']+)["\']', html)
for link in sorted(list(set(links))):
    print(link)
