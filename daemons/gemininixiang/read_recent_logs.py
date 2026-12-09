import json
import os
from datetime import datetime

def read_logs(file_path, limit=5):
    if not os.path.exists(file_path):
        print(f"日志文件 {file_path} 不存在。")
        return

    try:
        with open(file_path, 'r', encoding='utf-8') as f:
            content = f.read()
        
        parts = content.split("\n---\n")
        # 过滤掉空块
        entries = [p.strip() for p in parts if p.strip()]
        
        print(f"=== 最近 {min(len(entries), limit)} 条 API 调用记录 ===")
        
        for i, entry in enumerate(entries[-limit:]):
            try:
                data = json.loads(entry)
                ts = data.get('timestamp', '未知时间')
                acc = data.get('account_index', '未知')
                req = data.get('request', {})
                resp = data.get('response', {})
                err = data.get('error')

                print(f"\n[{i+1}] 时间: {ts} | 账号: {acc}")
                
                # 打印请求预览
                msgs = req.get('messages', [])
                if msgs:
                    last_user_msg = next((m for m in reversed(msgs) if m.get('role') == 'user'), None)
                    if last_user_msg:
                        content = last_user_msg.get('content', '')
                        if isinstance(content, list):
                            content = " ".join([item.get('text', '') for item in content if item.get('type') == 'text'])
                        print(f"    用户: {content[:100]}...")

                # 打印响应预览
                if err:
                    print(f"    错误: \033[91m{err}\033[0m")
                elif resp:
                    choices = resp.get('choices', [])
                    if choices:
                        msg = choices[0].get('message', {})
                        text = msg.get('content', '')
                        tool_calls = msg.get('tool_calls', [])
                        
                        if tool_calls:
                            print(f"    AI \033[92m[工具调用]\033[0m: {[tc['function']['name'] for tc in tool_calls]}")
                        elif text:
                            print(f"    AI: {text[:100]}...")
                        else:
                            print("    AI: \033[93m[空响应]\033[0m")
                
                print("-" * 50)
            except Exception as e:
                print(f"解析某条记录时出错: {e}")

    except Exception as e:
        print(f"读取文件失败: {e}")

if __name__ == "__main__":
    # 默认查看最近 5 条
    read_logs("gemininixiang/api_logs.json", limit=5)
