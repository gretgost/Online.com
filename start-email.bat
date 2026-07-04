@echo off
title Online.com - Email Mode
cd /d "%~dp0"

echo ========================================
echo   Online.com - With Email Support
echo ========================================
echo.

:: Kill any existing processes
taskkill /f /im node.exe >nul 2>&1

:: Start MailDev (SMTP server + web interface)
echo [1/3] Starting MailDev email server...
start /min cmd /c "node node_modules\.bin\maildev"
timeout /t 3 >nul

:: Set SMTP env vars for MailDev
set SMTP_HOST=127.0.0.1
set SMTP_PORT=1025
set SMTP_SECURE=false
set SMTP_FROM=online@online.com

:: Start the chat server
echo [2/3] Starting Online.com chat server...
start /min node server.js
timeout /t 3 >nul

echo [3/3] Opening browser...
echo.
echo ========================================
echo   Chat:  http://localhost:3000
echo   Email: http://localhost:1080
echo ========================================
echo.
echo   Open Email Dashboard to see verification codes!
echo.
start http://localhost:3000
start http://localhost:1080

echo Press any key to stop all services...
pause >nul

:: Stop all
taskkill /f /im node.exe >nul 2>&1
echo All services stopped.
pause >nul
