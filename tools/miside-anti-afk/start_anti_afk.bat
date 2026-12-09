@echo off
chcp 65001 >nul
title MiSide 全天候放养防挂机守护 v3.0
cd /d "%~dp0"
echo 正在启动 MiSide 全天候放养守护程序 (v3.0)...
python anti_afk.py
pause
