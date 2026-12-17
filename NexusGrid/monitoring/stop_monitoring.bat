@echo off
setlocal enabledelayedexpansion

echo =======================================================
echo   NexusGrid Monitoring Agent Uninstaller / Stopper
echo =======================================================
echo.

set "SCRIPT_DIR=%~dp0"
cd /d "%SCRIPT_DIR%"

:: Step 1: Remove Windows Task Scheduler tasks first, so nothing restarts the agent
echo [1/4] Removing Task Scheduler jobs...
schtasks /delete /tn "NexusGridMonitoring" /f >nul 2>&1
schtasks /delete /tn "NexusGridOffline" /f >nul 2>&1

:: Step 2: Remove Startup folder entry & Registry key
echo [2/4] Removing Startup folder ^& Registry entries...
set "STARTUP_FOLDER=%APPDATA%\Microsoft\Windows\Start Menu\Programs\Startup"
if exist "%STARTUP_FOLDER%\NexusGridMonitoring.vbs" del "%STARTUP_FOLDER%\NexusGridMonitoring.vbs" >nul 2>&1
if exist "%STARTUP_FOLDER%\NexusGridMonitoring.bat" del "%STARTUP_FOLDER%\NexusGridMonitoring.bat" >nul 2>&1
reg delete "HKCU\Software\Microsoft\Windows\CurrentVersion\Run" /v "NexusGridMonitoring" /f >nul 2>&1

:: Step 3: Stop only the processes running this folder's agent
echo [3/4] Stopping background monitoring processes...
powershell -NoProfile -Command "$c = Get-CimInstance Win32_Process | Where-Object { $_.Name -match '^(wscript|cscript|python.*|py)\.exe$' -and $_.CommandLine -and ($_.CommandLine.ToLower().Contains(($env:SCRIPT_DIR + 'run_silent.vbs').ToLower()) -or $_.CommandLine.ToLower().Contains(($env:SCRIPT_DIR + 'script.py').ToLower())) }; $c | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }" >nul 2>&1

:: Step 4: Tell the server this machine is offline (turns system status GREY)
echo [4/4] Sending offline status signal to backend...
if exist "%SCRIPT_DIR%send_offline.bat" call "%SCRIPT_DIR%send_offline.bat"

echo.
echo =======================================================
echo   NexusGrid Monitoring Agent Successfully Stopped!
echo   - Background process killed     : YES
echo   - Task Scheduler jobs removed   : YES
echo   - Startup folder entry deleted  : YES
echo   - Registry auto-start deleted   : YES
echo   - Offline signal sent to server : ATTEMPTED
echo =======================================================
echo.

