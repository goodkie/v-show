@echo off
chcp 65001 >nul
title XPIDER Privacy Gateway Suite - Owner UAT Cleanup
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0uat_launcher.ps1" -Action cleanup
pause
