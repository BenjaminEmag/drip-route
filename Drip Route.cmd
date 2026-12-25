@echo off
title Drip Route
cd /d "%~dp0"
where node >nul 2>nul || (echo Drip Route needs Node.js, from nodejs.org & pause & exit /b 1)
node website\server.js --open
if errorlevel 1 pause
