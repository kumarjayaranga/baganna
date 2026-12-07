@echo off
rem Runs Baganna in your browser straight from the source (no install needed).
title Baganna
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 (
  echo Node.js is not installed. Install it from https://nodejs.org and run this again.
  pause
  exit /b 1
)
node server.js --open
if errorlevel 1 pause
