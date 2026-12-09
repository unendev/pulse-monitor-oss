import httpx
import json
import time

API_URL = "http://127.0.0.1:8300/v1/chat/completions"
API_KEY = "sk-geminixxxxx"

def test_context_limit(char_count):
    print(f"\n测试字符长度: {char_count}")
    # 生成指定长度的垃圾字符
    garbage_text = "A" * char_count
    
    payload = {
        "model": "gemini-3.0-flash",
        "messages": [
            {"role": "user", "content": f"请记住以下乱码并回复'收到':\n{garbage_text}"}
        ],
        "stream": False
    }
    
    headers = {
        "Authorization": f"Bearer {API_KEY}",
        "Content-Type": "application/json"
    }
    
    start_time = time.time()
    try:
        # 增加超时时间，因为大数据量传输较慢
        with httpx.Client(timeout=120.0) as client:
            response = client.post(API_URL, json=payload, headers=headers)
            
        duration = time.time() - start_time
        print(f"响应状态码: {response.status_code}")
        print(f"耗时: {duration:.2f}s")
        
        if response.status_code == 200:
            resp_json = response.json()
            content = resp_json['choices'][0]['message']['content']
            print(f"回复内容预览: {content[:50]}...")
            return True
        else:
            print(f"错误响应: {response.text}")
            return False
    except Exception as e:
        print(f"请求发生异常: {e}")
        return False

if __name__ == "__main__":
    # 测试几个关键阈值
    # 1. 原先单条 40k 限制附近的测试 (50k)
    # 2. 超过原先 70k 总量限制的测试 (80k)
    # 3. 接近 150k 新限制的测试 (120k)
    
    test_points = [150000, 200000, 300000, 500000]
    
    for pt in test_points:
        success = test_context_limit(pt)
        if not success:
            print(f"在 {pt} 字符处失败，停止后续测试。")
            break
        time.sleep(2) # 稍微停顿，避免请求过快
