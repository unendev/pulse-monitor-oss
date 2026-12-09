@echo off
chcp 65001 >nul
cd /d d:\Study\Vue-\找到gemini反代\gemininixiang

echo ========================================
echo  [1] runtime.log - 请求级日志（最近10行）
echo ========================================
powershell -Command "Get-Content runtime.log -Tail 10"
echo.

echo ========================================
echo  [2] debug_stream.log - 今日工具调用记录
echo ========================================
findstr "2026-06-02.*tool_calls" debug_stream.log
echo.

echo ========================================
echo  [3] debug_stream.log - content fallback 污染
echo ========================================
findstr "content.*\\\"}" debug_stream.log
echo.

echo ========================================
echo  [4] api_logs.json - 最后一条记录
echo ========================================
python -c "import json; f=open('api_logs.json','r',encoding='utf-8'); d=json.load(f); f.close(); print(json.dumps(d[-1],indent=2,ensure_ascii=False))" 2>nul
echo.

echo ========================================
echo  [5] debug_stream.log - ADAPTER IN（原始XML流）
echo ========================================
findstr "2026-06-02.*\[ADAPTER IN\]" debug_stream.log
echo.

echo ========================================
echo  [6] debug_stream.log - ADAPTER OUT（最后5行）
echo ========================================
powershell -Command "Get-Content debug_stream.log -Tail 5"
echo.

echo ===== 诊断完成 =====
pause
