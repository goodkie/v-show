@echo off
chcp 65001 >nul
title XPIDER Privacy Gateway Suite - Owner UAT Cleanup (P0-HARDENED)
rem Zero ExecutionPolicy Bypass: honors current OS PowerShell policy; fails closed with BLOCKED_POLICY if blocked.
powershell.exe -NoProfile -File "%~dp0uat_launcher.ps1" -Action cleanup %*
set "RC=%ERRORLEVEL%"
if not "%RC%"=="0" (
  echo [UAT_CLEANUP_EXIT] Non-zero exit code: %RC% ^(if script execution was denied by OS policy, status is BLOCKED_POLICY^)
)
exit /b %RC%
