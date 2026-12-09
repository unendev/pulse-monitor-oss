import os
import sys
import json
import time
import httpx
import traceback

os.environ["HTTP_PROXY"] = "http://127.0.0.1:7897"
os.environ["HTTPS_PROXY"] = "http://127.0.0.1:7897"
sys.stdout.reconfigure(encoding="utf-8")

from client import GeminiClient

with open("config_data.json", "r", encoding="utf-8") as f:
    cfg = json.load(f)[0]

c = GeminiClient(
    secure_1psid=cfg.get("SECURE_1PSID", ""),
    secure_1psidts=cfg.get("SECURE_1PSIDTS", ""),
    snlm0e=cfg.get("SNLM0E", ""),
    bl="boq_gemini-web-uiserver_20261012.19_p1",
    cookies_str=cfg.get("FULL_COOKIE", ""),
    debug=True
)

prompt = "Hello! Who are you?"
print(f"Testing with prompt: {prompt}", flush=True)

try:
    for chunk in c.chat_stream(message=prompt):
        print(chunk, end="", flush=True)
    print("\n--- Done ---")
except Exception as e:
    print(f"\nCaught exception: {e}")
    traceback.print_exc()
