@echo off
cd /d "%~dp0"
start "" /min cmd /c "node server.js"
set CHROME="%ProgramFiles%\Google\Chrome\Application\chrome.exe"
if not exist %CHROME% set CHROME="%LOCALAPPDATA%\Google\Chrome\Application\chrome.exe"
start "" %CHROME% --app=http://127.0.0.1:8790 --window-size=1440,900 --disable-features=Translate
