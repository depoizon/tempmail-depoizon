@echo off
cd /d "%~dp0"
title Inbox Alias Backend
echo Starting Inbox Alias backend from:
echo %CD%
echo.
echo If port 3000 is busy, the backend will try port 3001 automatically.
echo Open http://localhost:3000 first. If another app owns it, open http://localhost:3001.
echo Press Ctrl+C to stop the server.
echo.
node server.js
echo.
echo Server stopped or failed. Press any key to close.
pause >nul
