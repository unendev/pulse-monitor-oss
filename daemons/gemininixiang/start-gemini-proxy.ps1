# D:\Study\Vue-\找到gemini反代\gemininixiang\start-gemini-proxy.ps1
# Gemini Proxy one-click launcher (PowerShell)

$projectPath = "D:\Study\Vue-\找到gemini反代\gemininixiang"
Set-Location $projectPath

Write-Host "==============================================" -ForegroundColor Cyan
Write-Host "🚀 Starting Gemini Proxy Server..." -ForegroundColor Cyan
Write-Host "==============================================" -ForegroundColor Cyan

# 1. Kill process on port 8300
Write-Host "🧹 Cleaning up port 8300..." -ForegroundColor Yellow
$port = 8300
$lines = netstat -ano | Select-String "LISTENING" | Where-Object { $_ -match ":$port\s" }
if ($lines) {
    $pids = $lines | ForEach-Object { [int]($_.ToString() -split '\s+')[-1] } | Select-Object -Unique
    foreach ($p in $pids) {
        Write-Host "  Killing process (PID $p) occupying port $port..." -ForegroundColor Yellow
        Stop-Process -Id $p -Force -ErrorAction SilentlyContinue
    }
}

# 2. Check Python
if (!(Get-Command python -ErrorAction SilentlyContinue)) {
    Write-Host "❌ Python is not installed or not in PATH." -ForegroundColor Red
    pause
    exit 1
}

# 3. Run server.py
Write-Host "🚀 Launching server.py..." -ForegroundColor Green
python -W ignore -u server.py

if ($LASTEXITCODE -ne 0) {
    Write-Host "`n[ERROR] Server crashed." -ForegroundColor Red
    pause
}
