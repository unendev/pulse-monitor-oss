@echo off
cd /d "%~dp0"

echo [GeminiNixiang] Starting service...
echo [GeminiNixiang] Proxy: http://127.0.0.1:7897
echo [GeminiNixiang] URL: http://127.0.0.1:8300

set HTTP_PROXY=http://127.0.0.1:7897
set HTTPS_PROXY=http://127.0.0.1:7897
set PYTHONIOENCODING=utf-8
set TZ=Asia/Shanghai

where uv >nul 2>nul
if %errorlevel% equ 0 (
    echo [GeminiNixiang] Running via uv...
    uv run server.py
) else (
    echo [GeminiNixiang] uv not found. Searching for python...
    set "PY_EXE=python"
    if exist "D:\Study\Vue-\congnee\cognee-mcp\.venv\Scripts\python.exe" (
        set "PY_EXE=D:\Study\Vue-\congnee\cognee-mcp\.venv\Scripts\python.exe"
    ) else if exist "C:\Users\a1634\.workbuddy\binaries\python\versions\3.13.12\python.exe" (
        set "PY_EXE=C:\Users\a1634\.workbuddy\binaries\python\versions\3.13.12\python.exe"
    )
    %PY_EXE% server.py
)
if errorlevel 1 goto error
exit /b 0

:error
echo.
echo [ERROR] Service crashed with exit code %errorlevel%
pause
