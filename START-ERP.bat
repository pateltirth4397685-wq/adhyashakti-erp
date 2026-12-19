@echo off
title Adhyashakti Air Technology ERP
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 (
  echo Node.js is not installed. Download the LTS version from https://nodejs.org and run this file again.
  pause
  exit /b
)
if not exist node_modules (
  echo First run: installing... please wait 1-2 minutes.
  call npm install
)
echo.
echo Starting Adhyashakti ERP at http://localhost:5173  (keep this window open)
start "" http://localhost:5173
call npm run dev
pause
