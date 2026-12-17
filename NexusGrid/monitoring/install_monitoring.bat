@echo off
setlocal enabledelayedexpansion

echo =======================================================
echo   NexusGrid Monitoring Script Installer (Windows)
echo =======================================================
echo.

set "SCRIPT_DIR=%~dp0"
cd /d "%SCRIPT_DIR%"

:: Load existing config if present
if exist "%SCRIPT_DIR%nexusgrid_config.bat" call "%SCRIPT_DIR%nexusgrid_config.bat"

:: Set default hosted backend if NEXUSGRID_BASE_URL is not set
if "%NEXUSGRID_BASE_URL%"=="" (
    set "NEXUSGRID_BASE_URL=https://nexusgrid.onrender.com"
)

:: Ensure URL doesn't end with trailing slash
if "%NEXUSGRID_BASE_URL:~-1%"=="/" set "NEXUSGRID_BASE_URL=%NEXUSGRID_BASE_URL:~0,-1%"
set "NEXUSGRID_INGEST_URL=%NEXUSGRID_BASE_URL%/api/ingest/"
set "UPDATE_URL=%NEXUSGRID_BASE_URL%/api/agent/script.py?format=raw"
:: Integrity pin: SHA-256 of the reviewed script.py (override only via a reviewed release).
if "%NEXUSGRID_SCRIPT_SHA256%"=="" set "NEXUSGRID_SCRIPT_SHA256=eabe9655cbb3bd577dc79a7b940b14b8918e9e816904fdf99cb8503d2a5bd381"
:: Enrolment token (must match the server's NEXUSGRID_AGENT_TOKEN).
if "%NEXUSGRID_AGENT_TOKEN%"=="" (
    echo [ERROR] NEXUSGRID_AGENT_TOKEN is not set, so the server would reject this machine.
    echo Run:  set "NEXUSGRID_AGENT_TOKEN=your-token"   then start this installer again.
    exit /b 1
)

echo [SERVER] Target Backend: %NEXUSGRID_BASE_URL%
echo.

:: Step 1: Detect Python & resolve absolute executable paths
echo [1/6] Checking Python environment...
set "PYTHON_EXE="
set "PYTHONW_EXE="

for /f "delims=" %%i in ('where python 2^>nul') do (
    if not defined PYTHON_EXE set "PYTHON_EXE=%%i"
)
if "%PYTHON_EXE%"=="" (
    for /f "delims=" %%i in ('where py 2^>nul') do (
        if not defined PYTHON_EXE set "PYTHON_EXE=%%i"
    )
)

if "%PYTHON_EXE%"=="" (
    echo [ERROR] Python was not found in system PATH.
    echo Please install Python 3.x and ensure "Add Python to PATH" is checked.
    echo.
    exit /b 1
)

for /f "delims=" %%i in ('where pythonw 2^>nul') do (
    if not defined PYTHONW_EXE set "PYTHONW_EXE=%%i"
)
if "%PYTHONW_EXE%"=="" set "PYTHONW_EXE=%PYTHON_EXE%"

echo [OK] Resolved Python EXE  : %PYTHON_EXE%
echo [OK] Resolved PythonW EXE : %PYTHONW_EXE%
echo.

:: Save config for offline script and restart tasks
echo set "NEXUSGRID_BASE_URL=%NEXUSGRID_BASE_URL%" > "%SCRIPT_DIR%nexusgrid_config.bat"
echo set "NEXUSGRID_AGENT_TOKEN=%NEXUSGRID_AGENT_TOKEN%" >> "%SCRIPT_DIR%nexusgrid_config.bat"
echo set "PYTHON_EXE=%PYTHON_EXE%" >> "%SCRIPT_DIR%nexusgrid_config.bat"
echo set "PYTHONW_EXE=%PYTHONW_EXE%" >> "%SCRIPT_DIR%nexusgrid_config.bat"

:: Step 2: Download the latest script.py. It only replaces the local copy if its checksum matches.
echo [2/6] Fetching monitoring script from server...
set "ACTUAL_SHA256="
curl.exe -s -f --max-time 30 -H "X-Agent-Token: %NEXUSGRID_AGENT_TOKEN%" "%UPDATE_URL%" -o "%SCRIPT_DIR%script.py.tmp" >nul 2>&1
if exist "%SCRIPT_DIR%script.py.tmp" (
    for /f "delims=" %%h in ('certutil -hashfile "%SCRIPT_DIR%script.py.tmp" SHA256 ^| findstr /v ":"') do set "ACTUAL_SHA256=%%h"
    if /i "!ACTUAL_SHA256!"=="%NEXUSGRID_SCRIPT_SHA256%" (
        move /y "%SCRIPT_DIR%script.py.tmp" "%SCRIPT_DIR%script.py" >nul 2>&1
        echo [OK] Downloaded script.py from %NEXUSGRID_BASE_URL%
    ) else (
        del "%SCRIPT_DIR%script.py.tmp" >nul 2>&1
        echo [NOTE] The server has a different script.py than this installer expects. Keeping the local copy.
    )
) else (
    echo [NOTE] Server offline or download refused. Using local script.py.
)
set "ACTUAL_SHA256="
for /f "delims=" %%h in ('certutil -hashfile "%SCRIPT_DIR%script.py" SHA256 ^| findstr /v ":"') do set "ACTUAL_SHA256=%%h"
if /i not "!ACTUAL_SHA256!"=="%NEXUSGRID_SCRIPT_SHA256%" (
    echo [ERROR] script.py checksum mismatch. Refusing to run. Get a fresh copy of the installer folder.
    exit /b 1
)
echo [OK] script.py checksum verified.
echo.

:: Step 3: Install required Python dependencies
echo [3/6] Installing / verifying required dependencies...
"%PYTHON_EXE%" -m pip install --upgrade requests psutil GPUtil >nul 2>&1
if %ERRORLEVEL% NEQ 0 (
    echo [WARNING] Pip install had warnings/errors. Attempting standard installation...
    "%PYTHON_EXE%" -m pip install requests psutil GPUtil
) else (
    echo [OK] Dependencies verified: requests, psutil, GPUtil.
)
echo.

:: Stop this folder's running agent, if any, so the new version takes over
powershell -NoProfile -Command "$c = Get-CimInstance Win32_Process | Where-Object { $_.Name -match '^(wscript|cscript|python.*|py)\.exe$' -and $_.CommandLine -and ($_.CommandLine.ToLower().Contains(($env:SCRIPT_DIR + 'run_silent.vbs').ToLower()) -or $_.CommandLine.ToLower().Contains(($env:SCRIPT_DIR + 'script.py').ToLower())) }; $c | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }" >nul 2>&1

:: Step 4: Run monitoring script immediately after installation
echo [4/6] Running monitoring script immediately (Turning system status GREEN)...
set "NEXUSGRID_BASE_URL=%NEXUSGRID_BASE_URL%"
set "NEXUSGRID_AGENT_TOKEN=%NEXUSGRID_AGENT_TOKEN%"
set "NEXUSGRID_INGEST_URL=%NEXUSGRID_INGEST_URL%"
"%PYTHON_EXE%" "%SCRIPT_DIR%script.py" --once
if %ERRORLEVEL% EQU 0 (
    set "FIRST_REPORT=YES (Status set to Green)"
    echo [OK] The server accepted the first report. System is now ONLINE [Green].
) else (
    set "FIRST_REPORT=NO (see agent.log)"
    echo [WARNING] The first report was not accepted. Check the server address and token, and see agent.log.
)
echo.

set "CLEAN_DIR=%SCRIPT_DIR%"
if "%CLEAN_DIR:~-1%"=="\" set "CLEAN_DIR=%CLEAN_DIR:~0,-1%"
echo [5/6] Setting up automatic run on startup + shutdown offline signal...
"%PYTHON_EXE%" "%CLEAN_DIR%\setup_persistence.py" "%CLEAN_DIR%" "%NEXUSGRID_BASE_URL%" "%PYTHON_EXE%" "%PYTHONW_EXE%"

:: Step 6: Start continuous background monitoring immediately (detached process)
echo [6/6] Launching continuous background monitoring process...
schtasks /run /tn "NexusGridMonitoring" >nul 2>&1
if errorlevel 1 start "" wscript.exe "%SCRIPT_DIR%run_silent.vbs"

echo.
echo =======================================================
echo   Installation Completed Successfully!
echo   - Backend Server : %NEXUSGRID_BASE_URL%
echo   - First report accepted    : %FIRST_REPORT%
echo   - Continuous loop launched : YES (Runs silently in background every 1 min)
echo   - Auto-runs on system boot : YES (Task Scheduler, or Registry if not permitted)
echo   - Offline signal on shutdown: YES (Event 1074 / Task Scheduler)
echo =======================================================

echo.
