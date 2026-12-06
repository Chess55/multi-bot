@echo off
cd /d "%~dp0"
title Light Yagami bot
set WA_BROWSER=windows
echo Starting the bot... (close this window or press Ctrl+C to stop it)
echo.
npx tsx src/index.ts
echo.
echo The bot stopped. Press any key to close this window.
pause >nul
