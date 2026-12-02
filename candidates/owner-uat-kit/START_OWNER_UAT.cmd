@echo off
chcp 65001 >nul
title XPIDER Privacy Gateway Suite - Owner One-Click UAT Launcher (ISOLATED / RELEASE HOLD)
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0uat_launcher.ps1" %*
pause
