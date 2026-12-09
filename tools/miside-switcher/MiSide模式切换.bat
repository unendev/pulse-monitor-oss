@echo off
chcp 65001 >nul
title MiSide 模式切换器
python "%~dp0miside_switcher.py" %*
echo.
pause
