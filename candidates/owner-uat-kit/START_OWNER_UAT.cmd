@echo off
chcp 65001 >nul
title XPIDER Privacy Gateway Suite - Owner UAT Launcher (P0-HARDENED / RELEASE HOLD)
rem Zero ExecutionPolicy Bypass: honors current OS PowerShell policy; fails closed with BLOCKED_POLICY if blocked.
powershell.exe -NoProfile -File "%~dp0uat_launcher.ps1" %*
set "RC=%ERRORLEVEL%"
if not "%RC%"=="0" (
  echo [UAT_LAUNCHER_EXIT] Non-zero exit code: %RC% ^(if script execution was denied by OS policy, status is BLOCKED_POLICY^)
)
exit /b %RC%
