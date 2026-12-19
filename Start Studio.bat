@echo off
cd /d "%~dp0"
where node >nul 2>nul || (
 echo Install Node.js 24 LTS from https://nodejs.org/ then reopen this file.
 pause
 exit /b 1
)
node setup/start.mjs
if errorlevel 1 pause
