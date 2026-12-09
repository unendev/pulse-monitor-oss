@echo off
chcp 65001 >nul
title 恢复 MiSide 原始 GameAssembly.dll
echo 正在还原官方原始 GameAssembly.dll...
copy /Y "E:\Games\Steam\steamapps\common\MiSide\GameAssembly.dll.original_bak" "E:\Games\Steam\steamapps\common\MiSide\GameAssembly.dll"
echo 还原完成！已恢复官方原版二进制。
pause
