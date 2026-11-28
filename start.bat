@echo off
rem Starts Sofacrew. The first time (no node_modules yet) it installs the dependencies and
rem runs the doctor, which checks that Node.js, ffmpeg and the folders are in order.
cd /d "%~dp0"
title Sofacrew

where node >nul 2>nul
if errorlevel 1 (
  echo Node.js is required: https://nodejs.org/ ^(current LTS^)
  pause
  exit /b 1
)

if not exist node_modules (
  echo First start: installing dependencies...
  call npm ci --omit=dev
  if errorlevel 1 ( pause & exit /b 1 )
  call npm run doctor
)

echo Sofacrew is starting. Open http://localhost:8080 once it says it is listening.
echo Leave this window open while you watch: closing it stops Sofacrew.
node server/index.js
pause
