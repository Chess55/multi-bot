@echo off
title Light Yagami public link
echo Starting the public link. Press Enter if it asks for a password.
echo.
ssh -p 443 -R0:127.0.0.1:3000 a.pinggy.io
echo.
echo The tunnel closed. Press any key to close this window.
pause >nul
