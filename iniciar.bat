@echo off
chcp 65001 >nul
cd /d "%~dp0"
if not exist node_modules call npm install
echo Preparando o Email Reader 77 Pro...
call npm run build || (pause & exit /b 1)
call npx electron .
